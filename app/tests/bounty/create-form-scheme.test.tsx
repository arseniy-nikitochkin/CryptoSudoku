/**
 * The creator's choice of proof scheme (spec 8 "Proof mode", "Creating"; 15.2): the form
 * shows the admission mode switch and the choice of one scheme, as radio buttons grouped by proof
 * system, and sends exactly one scheme id, as `scheme`.
 */

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { boot, type Sim } from "../helpers/sim.ts";

const hold = vi.hoisted(() => ({
  gateway: null as unknown,
  signer: null as unknown,
  navigate: null as unknown as (args: unknown) => Promise<void>,
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => hold.navigate,
}));
vi.mock("../../src/features/wallet/gateway.ts", () => ({
  getNetwork: () => "simulation",
  subscribeNetwork: () => () => {},
  loadGateway: () => Promise.resolve(hold.gateway),
  whenGatewayLoaded: (cb: (g: unknown) => void) => cb(hold.gateway),
  useGatewayState: () => ({ gateway: hold.gateway, error: null }),
  useGateway: () => hold.gateway,
  useGatewayIfLoaded: () => hold.gateway,
  warmGateway: Object.assign(() => Promise.resolve(), { prefetch: "intent-and-idle" }),
}));
vi.mock("../../src/features/wallet/signer.ts", () => ({
  useSigner: () => hold.signer,
  chooseDemoKey: () => Promise.resolve(hold.signer),
}));

const { CreateForm } = await import("../../src/features/bounty/CreateForm.tsx");

let sim: Sim;
const inputs: Array<{ mode?: string; scheme?: number }> = [];
beforeEach(async () => {
  sim = await boot();
  const gw = sim.gw;
  // Records what the form hands the gateway, then does the real call.
  hold.gateway = new Proxy(gw, {
    get(target, prop, receiver) {
      if (prop === "createBounty")
        return (input: { mode?: string; scheme?: number }, ...rest: unknown[]) => {
          inputs.push(input);
          return (target.createBounty as (...a: unknown[]) => unknown)(input, ...rest);
        };
      const v = Reflect.get(target, prop, receiver);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
  hold.signer = await sim.signer();
  hold.navigate = vi.fn(async () => {});
  inputs.length = 0;
});
afterEach(() => {
  cleanup();
  sim.gw.dispose();
});

const CELLS = (() => {
  const c = new Uint8Array(16);
  c[0] = 1;
  return c;
})();

async function toProofMode() {
  const modes = screen.getByRole("radiogroup", { name: "Admission mode" });
  await act(async () => {
    fireEvent.click(within(modes).getByRole("radio", { name: /Zero-knowledge/ }));
  });
}
const radios = () => [
  ...document.querySelectorAll<HTMLInputElement>("fieldset[data-selected] input[type=radio]"),
];
const checked = () => radios().filter((r) => r.checked);
const text = () => document.body.textContent ?? "";

describe("the form in proof mode", () => {
  it("shows no scheme choice in commit-reveal mode, and one radio group of five schemes in proof mode", async () => {
    render(<CreateForm boxSide={2} cells={CELLS} />);
    expect(document.querySelector("fieldset[data-selected]")).toBeNull();
    await toProofMode();
    expect(screen.getByRole("group", { name: "Proof scheme" })).toBeTruthy();
    expect(radios()).toHaveLength(5);
    expect(new Set(radios().map((r) => r.name)).size).toBe(1);
    expect(
      document.querySelectorAll('fieldset[data-selected] input[type="checkbox"]'),
    ).toHaveLength(0);
  });

  it("starts with exactly one scheme chosen, the first the board size offers", async () => {
    render(<CreateForm boxSide={2} cells={CELLS} />);
    await toProofMode();
    expect(checked()).toHaveLength(1);
    expect(checked()[0]?.closest("[data-scheme]")?.getAttribute("data-scheme")).toBe(
      "groth16-arkworks",
    );
  });

  it("choosing another scheme leaves exactly that one chosen", async () => {
    render(<CreateForm boxSide={2} cells={CELLS} />);
    await toProofMode();
    for (const key of ["plonk-gnark", "stark-plonky3", "groth16-gnark", "groth16-circom"]) {
      const radio = document.querySelector<HTMLInputElement>(`[data-scheme="${key}"] input`);
      await act(async () => {
        fireEvent.click(radio as HTMLInputElement);
      });
      expect(checked().map((r) => r.closest("[data-scheme]")?.getAttribute("data-scheme"))).toEqual(
        [key],
      );
    }
  });

  it("suggests nothing of accepting several: no weakest link, no ticking, no at least one", async () => {
    render(<CreateForm boxSide={2} cells={CELLS} />);
    await toProofMode();
    expect(text()).not.toMatch(
      /weakest|least safe|tick at least|at least one scheme|several schemes/i,
    );
    expect(text()).not.toMatch(/\bTick\b/);
  });

  it("a commit-reveal create sends no scheme", async () => {
    render(<CreateForm boxSide={2} cells={CELLS} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Create bounty/ }));
    });
    await waitFor(() => expect(hold.navigate).toHaveBeenCalledTimes(1), { timeout: 8_000 });
    expect(inputs[0]?.mode ?? "commit-reveal").toBe("commit-reveal");
    expect(inputs[0]?.scheme ?? 0).toBe(0);
  });

  it("in proof mode asks for one expiry in place of the two deadlines", async () => {
    render(<CreateForm boxSide={2} cells={CELLS} />);
    expect(text()).toMatch(/reveal/i);
    await toProofMode();
    expect(text()).toMatch(/expir/i);
    expect(text()).not.toMatch(/commit window|commit deadline/i);
  });

  it("sends exactly the one scheme id that is chosen, as a number", async () => {
    render(<CreateForm boxSide={2} cells={CELLS} />);
    await toProofMode();
    await act(async () => {
      fireEvent.click(
        document.querySelector<HTMLInputElement>(
          '[data-scheme="plonk-gnark"] input',
        ) as HTMLInputElement,
      );
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Create bounty/ }));
    });
    await waitFor(() => expect(hold.navigate).toHaveBeenCalledTimes(1), { timeout: 8_000 });
    expect(inputs).toHaveLength(1);
    expect(inputs[0]?.mode).toBe("proof");
    expect(inputs[0]?.scheme).toBe(65_002);
    expect("schemes" in (inputs[0] ?? {})).toBe(false);
  });

  it("sends the default scheme, arkworks (1), when the creator chooses nothing else", async () => {
    render(<CreateForm boxSide={2} cells={CELLS} />);
    await toProofMode();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Create bounty/ }));
    });
    await waitFor(() => expect(hold.navigate).toHaveBeenCalledTimes(1), { timeout: 8_000 });
    expect(inputs[0]?.scheme).toBe(1);
  });
});
