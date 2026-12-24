/**
 * The creator's form (spec 8 "Creator mode"): the check made when Create is
 * pressed, before anything is sent; the box that says nobody can win; the
 * solver that stops after 10 seconds; a generated board that counts as solved;
 * and the cancellation warning with the estimated reveal_deadline.
 */

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Signer } from "../../src/chain/index.ts";
import { solve as realSolve } from "../../src/sudoku/solver.ts";
import { solved } from "../helpers/boards.ts";
import { boot, type Sim } from "../helpers/sim.ts";

const hold = vi.hoisted(() => ({
  gateway: null as unknown,
  signer: null as unknown,
  navigate: null as unknown as (args: unknown) => Promise<void>,
  /** What the engine's `solve` does for the next call; null runs the real solver. */
  solve: null as null | ((...args: unknown[]) => Promise<unknown>),
  solveCalls: [] as unknown[][],
  known: null as null | Uint8Array,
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
vi.mock("../../src/sudoku/engine-client.ts", () => ({
  EngineCancelledError: class extends Error {},
  knownSolution: () => hold.known,
  getSudokuEngine: () => ({
    prewarm: () => {},
    solve: async (...args: unknown[]) => {
      hold.solveCalls.push(args);
      if (hold.solve) return hold.solve(...args);
      return realSolve(args[0] as 2, args[1] as Uint8Array);
    },
  }),
}));

const { CreateForm } = await import("../../src/features/bounty/CreateForm.tsx");

let sim: Sim;
beforeEach(async () => {
  sim = await boot();
  hold.gateway = sim.gw;
  hold.signer = await sim.signer();
  hold.navigate = vi.fn(async () => {});
  hold.solve = null;
  hold.solveCalls = [];
  hold.known = null;
});
afterEach(() => {
  cleanup();
  sim.gw.dispose();
});

const created = () => sim.events.filter((e) => e.type === "tx.built").length;
const createButton = () => screen.getByRole("button", { name: /Create bounty/ });
/** A control the app disables keeps focus and says so with aria-disabled. */
const disabled = (el: HTMLElement) =>
  (el as HTMLButtonElement).disabled || el.getAttribute("aria-disabled") === "true";
const press = async () => {
  await act(async () => {
    fireEvent.click(createButton());
  });
};

/** A 4x4 board whose givens pass the check of 5.5 and which has solutions. */
const SOLVABLE = (() => {
  const cells = new Uint8Array(16);
  cells[0] = 1;
  return cells;
})();
/** Givens that pass 5.5 but leave cell 3 with no candidate: row 0 holds 1, 2, 3 and column 3 holds a 4. */
const UNSOLVABLE = (() => {
  const cells = new Uint8Array(16);
  cells.set([1, 2, 3, 0], 0);
  cells[7] = 4;
  return cells;
})();
/** Givens that break 5.5: 1 twice in row 0. */
const BROKEN = (() => {
  const cells = new Uint8Array(16);
  cells[0] = 1;
  cells[1] = 1;
  return cells;
})();

describe("the givens check when Create is pressed", () => {
  it("a board that fails it is refused, with the reason shown, no solver run and nothing sent", async () => {
    render(<CreateForm boxSide={2} cells={BROKEN} />);
    await press();
    await waitFor(() =>
      expect(document.querySelector("[data-form-problem]")?.textContent).toBe(
        "The givens repeat 1 in row 1.",
      ),
    );
    expect(hold.solveCalls).toHaveLength(0);
    expect(created()).toBe(0);
    expect(hold.navigate).not.toHaveBeenCalled();
  });

  it("a board that passes it goes on to the solver and then creates the bounty", async () => {
    render(<CreateForm boxSide={2} cells={SOLVABLE} />);
    await press();
    await waitFor(() => expect(hold.navigate).toHaveBeenCalledTimes(1));
    expect(hold.solveCalls).toHaveLength(1);
    expect(created()).toBeGreaterThan(0);
  });
});

describe("a board with no solution", () => {
  it("shows the warning, keeps Create disabled, and sends nothing, until the box is ticked", async () => {
    render(<CreateForm boxSide={2} cells={UNSOLVABLE} />);
    await press();
    await waitFor(() =>
      expect(document.querySelector("[data-warning=no-solution]")).not.toBeNull(),
    );
    expect(document.querySelector("[data-warning=no-solution]")?.textContent).toMatch(
      /no solution, so nobody can win/,
    );
    expect(disabled(createButton())).toBe(true);
    expect(created()).toBe(0);
    // A disabled button cannot be pressed.
    fireEvent.click(createButton());
    expect(created()).toBe(0);
    expect(hold.navigate).not.toHaveBeenCalled();
  });

  it("ticking the box enables Create, and Create then proceeds for that board", async () => {
    render(<CreateForm boxSide={2} cells={UNSOLVABLE} />);
    await press();
    await waitFor(() =>
      expect(document.querySelector("[data-warning=no-solution]")).not.toBeNull(),
    );
    fireEvent.click(screen.getByRole("checkbox", { name: /Nobody can win/ }));
    await waitFor(() => expect(disabled(createButton())).toBe(false));
    await press();
    await waitFor(() => expect(hold.navigate).toHaveBeenCalledTimes(1));
    expect(created()).toBeGreaterThan(0);
  });

  it("editing the board clears the box and disables Create again", async () => {
    const view = render(<CreateForm boxSide={2} cells={UNSOLVABLE} />);
    await press();
    await waitFor(() =>
      expect(document.querySelector("[data-warning=no-solution]")).not.toBeNull(),
    );
    fireEvent.click(screen.getByRole("checkbox", { name: /Nobody can win/ }));
    await waitFor(() => expect(disabled(createButton())).toBe(false));
    // Edit the board to another that has no solution either.
    const edited = UNSOLVABLE.slice();
    edited[15] = 2;
    view.rerender(<CreateForm boxSide={2} cells={edited} />);
    // The earlier board's answer does not carry over: Create is open to a new check, and the
    // box, which was for the earlier board, is not ticked once the new board is checked.
    await press();
    await waitFor(() =>
      expect(
        (screen.getByRole("checkbox", { name: /Nobody can win/ }) as HTMLInputElement).checked,
      ).toBe(false),
    );
    expect(disabled(createButton())).toBe(true);
    expect(created()).toBe(0);
  });

  it("going back to the earlier board does not bring the ticked box back", async () => {
    const view = render(<CreateForm boxSide={2} cells={UNSOLVABLE} />);
    await press();
    await waitFor(() =>
      expect(document.querySelector("[data-warning=no-solution]")).not.toBeNull(),
    );
    fireEvent.click(screen.getByRole("checkbox", { name: /Nobody can win/ }));
    const other = UNSOLVABLE.slice();
    other[15] = 2;
    view.rerender(<CreateForm boxSide={2} cells={other} />);
    view.rerender(<CreateForm boxSide={2} cells={UNSOLVABLE} />);
    await waitFor(() => {
      const box = screen.queryByRole("checkbox", { name: /Nobody can win/ });
      expect(box === null || !(box as HTMLInputElement).checked).toBe(true);
    });
  });
});

describe("the solver stops after 10 seconds", () => {
  it("asks for at most 10 s, warns that this was not checked, and Create stays available and creates", async () => {
    hold.solve = async () => ({
      status: "gave-up",
      reason: "time-limit",
      nodes: 1,
      elapsedMs: 10_000,
    });
    render(<CreateForm boxSide={2} cells={SOLVABLE} />);
    await press();
    await waitFor(() =>
      expect(document.querySelector("[data-warning=not-checked]")).not.toBeNull(),
    );
    expect(document.querySelector("[data-warning=not-checked]")?.textContent).toMatch(
      /stopped after 10 seconds, so whether this board has a solution was not checked/,
    );
    expect(hold.solveCalls[0]?.[2]).toMatchObject({ timeLimitMs: 10_000 });
    expect(disabled(createButton())).toBe(false);
    expect(created()).toBe(0);
    await press();
    await waitFor(() => expect(hold.navigate).toHaveBeenCalledTimes(1));
    expect(created()).toBeGreaterThan(0);
  });
});

describe("a generated board that was not edited", () => {
  it("counts as solved: the solver is not asked, and the bounty is created", async () => {
    hold.known = solved(2, 1);
    render(<CreateForm boxSide={2} cells={SOLVABLE} />);
    await press();
    await waitFor(() => expect(hold.navigate).toHaveBeenCalledTimes(1));
    expect(hold.solveCalls).toHaveLength(0);
    expect(document.querySelector("[data-warning=no-solution]")).toBeNull();
    expect(document.querySelector("[data-warning=not-checked]")).toBeNull();
  });
});

describe("the cancellation warning", () => {
  it("says a bounty cannot be cancelled and shows the estimated reveal_deadline as a date and time", async () => {
    render(<CreateForm boxSide={2} cells={SOLVABLE} />);
    const warning = () => document.querySelector("[data-warning=cancellation]");
    await waitFor(() => expect(warning()?.querySelector("time")).not.toBeNull());
    expect(warning()?.textContent).toMatch(/A bounty cannot be cancelled/);
    const shown = warning()?.querySelector("time");
    const estimate = Date.parse(shown?.getAttribute("dateTime") ?? "") / 1000;
    // A date and a time of day, as text.
    expect(shown?.textContent).toMatch(/\d{1,2} \w{3} \d{4}, \d{2}:\d{2}/);

    // The deadline the transaction then carries: the form's defaults are 1 hour, then 1 day.
    await press();
    await waitFor(() => expect(hold.navigate).toHaveBeenCalledTimes(1));
    const call = (hold.navigate as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as {
      params: { bountyId: string };
    };
    const view = await sim.gw.getBounty(call.params.bountyId as never);
    const actual = view?.account.revealDeadline ?? 0;
    expect(Math.abs(actual - estimate)).toBeLessThanOrEqual(60);
    // Against the chain's clock, not an arbitrary time: commit hour + 60 s gap + reveal day.
    const clock = (await sim.gw.getClock()).unixTimestamp;
    expect(actual - clock).toBeGreaterThanOrEqual(3_600 + 60 + 86_400 - 5);
    expect(actual - clock).toBeLessThanOrEqual(3_600 + 60 + 86_400 + 120);
  });

  it("follows the schedule chosen: a longer reveal window moves the date", async () => {
    render(<CreateForm boxSide={2} cells={SOLVABLE} />);
    const stamp = () =>
      Date.parse(
        document.querySelector("[data-warning=cancellation] time")?.getAttribute("dateTime") ?? "",
      ) / 1000;
    await waitFor(() => expect(Number.isFinite(stamp())).toBe(true));
    const before = stamp();
    fireEvent.change(screen.getByDisplayValue("1 day later"), { target: { value: "7d" } });
    await waitFor(() => expect(stamp() - before).toBeGreaterThanOrEqual(6 * 86_400 - 5));
    expect(stamp() - before).toBeLessThanOrEqual(6 * 86_400 + 5);
  });
});

describe("Create sends what the form shows when it finally runs", () => {
  /** The solver's answer is held until the test lets it go. */
  function holdSolver() {
    let release: (value: unknown) => void = () => {};
    hold.solve = () =>
      new Promise((resolve) => {
        release = resolve;
      });
    return (value: unknown) => release(value);
  }
  const solvedOutcome = { status: "solved", solution: solved(2, 1), nodes: 1, elapsedMs: 1 };
  const prizes = async () =>
    (
      await sim.gw.listBounties({
        creator: (hold.signer as Signer).address,
        includeClosed: true,
      })
    ).map((v) => v.account.prizePerWinner);

  it("a prize changed during the solvability check is not created with the old value", async () => {
    const before = (await prizes()).length;
    const view = render(<CreateForm boxSide={2} cells={SOLVABLE} />);
    const release = holdSolver();
    await press();
    await waitFor(() => expect(hold.solveCalls).toHaveLength(1));
    // 0.5 SOL is the form's default, 0.7 the new value.
    fireEvent.change(screen.getByDisplayValue("0.5"), { target: { value: "0.7" } });
    await act(async () => {
      release(solvedOutcome);
    });
    await new Promise((r) => setTimeout(r, 150));
    const after = await prizes();
    // Either nothing was created, or it was created with the value on screen.
    expect(after.slice(before).every((p) => p === 700_000_000n)).toBe(true);
    view.unmount();
  });

  it("leaving the page during the check creates nothing", async () => {
    const before = (await prizes()).length;
    const view = render(<CreateForm boxSide={2} cells={SOLVABLE} />);
    const release = holdSolver();
    await press();
    await waitFor(() => expect(hold.solveCalls).toHaveLength(1));
    view.unmount();
    release(solvedOutcome);
    await new Promise((r) => setTimeout(r, 150));
    expect(await prizes()).toHaveLength(before);
    expect(created()).toBe(0);
  });
});
