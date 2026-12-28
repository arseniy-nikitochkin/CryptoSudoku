/**
 * The devnet preview in the bounty screens (spec 8 "Devnet preview before M7
 * and M8"): with a gateway that cannot act (`available` false), Create and
 * every action control of the bounty panels are disabled with the reason, and
 * nothing is sent; puzzle generation and auto-fill stay available.
 */

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Signer } from "../../src/chain/index.ts";
import { solved } from "../helpers/boards.ts";
import { boot, createSol, type Puzzle, type Sim } from "../helpers/sim.ts";

const REASON =
  "This version of the app does not act on devnet yet. Use the simulated chain meanwhile.";

const hold = vi.hoisted(() => ({
  gateway: null as unknown,
  signer: null as unknown,
  navigate: null as unknown as (args: unknown) => Promise<void>,
  solveCalls: 0,
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => hold.navigate,
}));
vi.mock("../../src/features/wallet/gateway.ts", () => ({
  getNetwork: () => "devnet",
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
vi.mock("../../src/sudoku/engine-client.ts", async () => {
  const { solve } = await import("../../src/sudoku/solver.ts");
  return {
    EngineCancelledError: class extends Error {},
    knownSolution: () => null,
    getSudokuEngine: () => ({
      prewarm: async () => {},
      solve: async (boxSide: 2, givens: Uint8Array) => {
        hold.solveCalls++;
        return solve(boxSide, givens);
      },
    }),
  };
});

const { BountyScreen } = await import("../../src/features/bounty/BountyScreen.tsx");
const { CreateForm } = await import("../../src/features/bounty/CreateForm.tsx");

let sim: Sim;
beforeEach(async () => {
  sim = await boot();
  hold.navigate = vi.fn(async () => {});
  hold.solveCalls = 0;
});
afterEach(() => {
  cleanup();
  sim.gw.dispose();
});

/** The simulated gateway as the devnet preview presents itself: devnet, unable to act, no simulation controls. */
function asPreview(gw: object): unknown {
  return new Proxy(gw, {
    get(target, prop) {
      if (prop === "available") return false;
      if (prop === "network") return "devnet";
      if (prop === "simulation") return null;
      const value = Reflect.get(target, prop, target) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

const built = () => sim.events.filter((e) => e.type === "tx.built").length;
const isOff = (el: HTMLElement) =>
  (el as HTMLButtonElement).disabled || el.getAttribute("aria-disabled") === "true";
const reasons = () =>
  [...document.querySelectorAll("[data-unavailable]")].map((e) => e.textContent);

async function preview(signer: Signer, bounty: string) {
  const view = await sim.gw.getBounty(bounty as never);
  if (!view) throw new Error("no bounty");
  hold.gateway = asPreview(sim.gw);
  hold.signer = signer;
  return view;
}

/** Presses a disabled control: nothing may be sent. */
async function pressAndExpectNothing(name: RegExp) {
  const button = screen.getByRole("button", { name });
  expect(isOff(button)).toBe(true);
  const before = built();
  await act(async () => {
    fireEvent.click(button);
  });
  await new Promise((r) => setTimeout(r, 50));
  expect(built()).toBe(before);
}

const free = (seed: number): Puzzle => ({
  box: 2,
  givens: new Uint8Array(16),
  solution: solved(2, seed),
});

describe("the solver's controls", () => {
  it("Commit solution is disabled with the reason, and presses send nothing", async () => {
    const creator = await sim.signer();
    const solver = await sim.signer();
    const made = await createSol(sim, creator, free(3));
    const view = await preview(solver, made.bounty);
    render(<BountyScreen view={view} />);
    await waitFor(() => expect(document.querySelector("[data-next=commit]")).not.toBeNull());
    await pressAndExpectNothing(/^Commit solution$/);
    expect(reasons()).toContain(REASON);
  });

  it("Commit again is disabled with the reason once committed", async () => {
    const creator = await sim.signer();
    const solver = await sim.signer();
    const p = free(3);
    const made = await createSol(sim, creator, p);
    await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: solver });
    const view = await preview(solver, made.bounty);
    render(<BountyScreen view={view} />);
    await waitFor(() => expect(document.querySelector("[data-commit-again]")).not.toBeNull());
    await pressAndExpectNothing(/^Commit again$/);
    expect(reasons()).toContain(REASON);
  });

  it("Reveal is disabled with the reason", async () => {
    const creator = await sim.signer();
    const solver = await sim.signer();
    const p = free(3);
    const made = await createSol(sim, creator, p);
    await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: solver });
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-opens");
    const view = await preview(solver, made.bounty);
    render(<BountyScreen view={view} />);
    await waitFor(() => expect(document.querySelector("[data-next=reveal]")).not.toBeNull());
    await pressAndExpectNothing(/^Reveal/);
    expect(reasons()).toContain(REASON);
  });

  async function afterDeadline() {
    const creator = await sim.signer();
    const early = await sim.signer();
    const late = await sim.signer();
    const missed = await sim.signer();
    const p = free(3);
    const made = await createSol(sim, creator, p, { winners: 1 });
    await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: early });
    await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: late });
    await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: missed });
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-opens");
    await sim.gw.reveal({ bounty: made.bounty }, { signer: late });
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-deadline");
    return { creator, early, late, missed, made };
  }

  it("Claim prize is disabled with the reason", async () => {
    const { late, made } = await afterDeadline();
    const view = await preview(late, made.bounty);
    render(<BountyScreen view={view} />);
    await waitFor(() => expect(document.querySelector("[data-next=claim]")).not.toBeNull());
    await pressAndExpectNothing(/^Claim prize$/);
    expect(reasons()).toContain(REASON);
  });

  it("Recover rent is disabled with the reason", async () => {
    const { missed, made } = await afterDeadline();
    const view = await preview(missed, made.bounty);
    render(<BountyScreen view={view} />);
    await waitFor(() =>
      expect(document.querySelector("[data-next=close-submission]")).not.toBeNull(),
    );
    await pressAndExpectNothing(/^Recover rent$/);
    expect(reasons()).toContain(REASON);
  });
});

describe("the creator's controls on the bounty page", () => {
  it("Close and refund is disabled with the reason", async () => {
    const { creator, made } = await (async () => {
      const creator = await sim.signer();
      const solver = await sim.signer();
      const p = free(3);
      const made = await createSol(sim, creator, p);
      await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: solver });
      await sim.gw.simulation.jumpTo(made.bounty, "reveal-deadline");
      return { creator, made };
    })();
    const view = await preview(creator, made.bounty);
    render(<BountyScreen view={view} />);
    await waitFor(() => expect(document.querySelector("[data-creator=close]")).not.toBeNull());
    await pressAndExpectNothing(/^Close/);
    expect(reasons()).toContain(REASON);
  });

  it("Pay unpaid winners is disabled with the reason", async () => {
    const creator = await sim.signer();
    const late = await sim.signer();
    const early = await sim.signer();
    const p = free(3);
    const made = await createSol(sim, creator, p, { winners: 1 });
    await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: early });
    await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: late });
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-opens");
    await sim.gw.reveal({ bounty: made.bounty }, { signer: late });
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-deadline");
    await sim.gw.closeBounty({ bounty: made.bounty }, { signer: creator });
    const view = await preview(creator, made.bounty);
    render(<BountyScreen view={view} />);
    await waitFor(() =>
      expect(document.querySelector("[data-creator=pay-winners]")).not.toBeNull(),
    );
    await pressAndExpectNothing(/^Pay \d+ unpaid winner/);
    expect(reasons()).toContain(REASON);
  });
});

describe("the proof-mode and clock controls", () => {
  it("the clock controls are not offered on the preview", async () => {
    const creator = await sim.signer();
    const solver = await sim.signer();
    const made = await createSol(sim, creator, free(3));
    const view = await preview(solver, made.bounty);
    render(<BountyScreen view={view} />);
    await waitFor(() => expect(document.querySelector("[data-next=commit]")).not.toBeNull());
    expect(document.querySelector("[data-testing-aid-clock]")).toBeNull();
    expect(screen.queryByRole("button", { name: /Skip to reveal/ })).toBeNull();
  });

  it("a proof-mode bounty's Prove and submit is disabled with the reason", async () => {
    const solver = await sim.signer();
    // The seeded world holds proof-mode previews; take one that is open.
    const proof = (await sim.gw.listBounties({ mode: 1 })).find((v) => v.status.phase === "open");
    if (!proof) throw new Error("no open proof-mode bounty in the seed");
    const made = { bounty: proof.account.address };
    const view = await preview(solver, made.bounty);
    render(<BountyScreen view={view} />);
    await waitFor(() => expect(document.querySelector("[data-next=prove]")).not.toBeNull());
    const button = within(document.querySelector("[data-proof-action]") as HTMLElement).getByRole(
      "button",
      { name: /Choose a scheme|Prove and submit/ },
    );
    expect(isOff(button)).toBe(true);
    expect(reasons()).toContain(REASON);
  });
});

describe("Create", () => {
  it("is disabled with the reason, presses send nothing, and the proof-mode controls are hidden with it", async () => {
    const creator = await sim.signer();
    hold.gateway = asPreview(sim.gw);
    hold.signer = creator;
    const cells = new Uint8Array(16);
    cells[0] = 1;
    render(<CreateForm boxSide={2} cells={cells} />);
    const button = screen.getByRole("button", { name: /Create bounty/ });
    expect(isOff(button)).toBe(true);
    expect(reasons()).toContain(REASON);
    await act(async () => {
      fireEvent.click(button);
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(built()).toBe(0);
    expect(hold.navigate).not.toHaveBeenCalled();
    // The admission switch and the scheme checkboxes are hidden, with the reason.
    expect(screen.queryByRole("radio", { name: /proof/i })).toBeNull();
    expect(document.body.textContent).toContain(
      "The admission mode switch and the proof schemes are hidden",
    );
  });
});

describe("what stays available", () => {
  it("auto-fill on a bounty page is enabled and works", async () => {
    const creator = await sim.signer();
    const solver = await sim.signer();
    const made = await createSol(sim, creator, free(3));
    const view = await preview(solver, made.bounty);
    render(<BountyScreen view={view} />);
    await waitFor(() => expect(document.querySelector("[data-next=commit]")).not.toBeNull());
    const autofill = screen.getByRole("button", { name: /Auto-fill/ });
    expect(isOff(autofill)).toBe(false);
    await act(async () => {
      fireEvent.click(autofill);
    });
    await waitFor(() => expect(hold.solveCalls).toBe(1));
  });
});

describe("puzzle generation on the create page", () => {
  it("Generate stays available while Create is disabled", async () => {
    const creator = await sim.signer();
    hold.gateway = asPreview(sim.gw);
    hold.signer = creator;
    const { Route } = await import("../../src/routes/create.tsx");
    const Component = (Route.options as unknown as { component: () => React.ReactNode }).component;
    render(<Component />);
    const generate = screen.getByRole("button", { name: /Generate/ });
    expect(isOff(generate)).toBe(false);
    expect(isOff(screen.getByRole("button", { name: /Create bounty/ }))).toBe(true);
  });
});
