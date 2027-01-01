/**
 * The bounty page in proof mode on the simulation (spec 8 "Proof mode"): the one-party warning on
 * the page, the winners listed from their records, a second press that starts nothing, a cancelled
 * proof that sends nothing, a bounty whose scheme this app has no prover for, and a solution that
 * is kept nowhere. The page is driven as a person drives it, with the real stub prover and the
 * simulated program.
 */

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createMemorySolutionStore,
  type Signer,
  type SolutionStore,
} from "../../src/chain/index.ts";
import {
  createSimulatedGateway,
  type SimulatedGateway,
} from "../../src/chain/simulated/simulated-gateway.ts";
import { createInput, puzzle } from "../helpers/sim.ts";

const hold = vi.hoisted(() => ({ gateway: null as unknown, signer: null as unknown }));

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
vi.mock("../../src/chain/index.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/chain/index.ts")>()),
  getChainGateway: () => Promise.resolve(hold.gateway),
}));
vi.mock("../../src/features/wallet/signer.ts", () => ({
  useSigner: () => hold.signer,
  chooseDemoKey: () => Promise.resolve(hold.signer),
}));
vi.mock("../../src/sudoku/engine-client.ts", () => ({
  EngineCancelledError: class extends Error {},
  getSudokuEngine: () => ({ prewarm: async () => {}, solve: async () => ({ status: "gave-up" }) }),
}));

let gw: SimulatedGateway;
let store: SolutionStore;
const started: string[] = [];
const outcomes: string[] = [];
const sentFor = new Set<string>();

beforeEach(async () => {
  started.length = 0;
  outcomes.length = 0;
  sentFor.clear();
  store = createMemorySolutionStore();
  gw = await createSimulatedGateway({
    persist: false,
    bots: false,
    solutionStore: store,
    proverTimeScale: 0.05,
  });
  gw.simulation.setSpeed(16);
  gw.subscribe((e) => {
    if (e.type === "operation.started" && e.operation.kind === "prove-and-submit")
      started.push(e.operationId);
    if (e.type === "operation.finished" && e.kind === "prove-and-submit") outcomes.push(e.outcome);
    if (e.type === "tx.sent") sentFor.add(e.operationId);
  });
});
afterEach(() => {
  cleanup();
  gw.dispose();
  window.localStorage.clear();
});

const PUZ = puzzle(2, 9);

async function open(
  over: {
    scheme?: number;
    mode?: "proof" | "commit-reveal";
    asCreator?: boolean;
    mutate?: (b: { scheme: number }) => void;
    /** Holds `proveAndSubmit` back until released, so that a proof is running for as long as the test needs. */
    gate?: Promise<void>;
  } = {},
) {
  const { BountyScreen } = await import("../../src/features/bounty/BountyScreen.tsx");
  const creator = (await gw.simulation.addDemoSigner("creator")) as Signer;
  const solver = (await gw.simulation.addDemoSigner("solver")) as Signer;
  const gate = over.gate;
  hold.gateway = gate
    ? new Proxy(gw, {
        get(target, key) {
          if (key === "proveAndSubmit")
            return async (...args: Parameters<SimulatedGateway["proveAndSubmit"]>) => {
              await gate;
              return target.proveAndSubmit(...args);
            };
          const value = Reflect.get(target, key);
          return typeof value === "function" ? value.bind(target) : value;
        },
      })
    : gw;
  hold.signer = over.asCreator ? creator : solver;
  const proof = (over.mode ?? "proof") === "proof";
  const made = await gw.createBounty(
    createInput(
      PUZ,
      proof ? { mode: "proof", scheme: over.scheme ?? 1, schedule: { expiresIn: 3_600 } } : {},
    ),
    { signer: creator },
  );
  const bounty = gw.world.bounties.get(made.bounty);
  if (over.mutate && bounty) over.mutate(bounty);
  const view = await gw.getBounty(made.bounty);
  if (!view) throw new Error("no bounty");
  const rendered = render(<BountyScreen view={view} />);
  return { made, creator, solver, view, rendered, BountyScreen };
}

async function fillSolution() {
  await act(async () => {
    fireEvent.paste(screen.getByRole("grid"), {
      clipboardData: { getData: () => [...PUZ.solution].join("") },
    });
  });
  await waitFor(() => expect(document.body.textContent).toContain("Pasted a 4×4 solution"));
}

const prove = () => screen.getByRole("button", { name: /Prove and submit/ });

describe("the one-party setup warning on the bounty's page (spec 8)", () => {
  it.each([1, 2, 3])(
    "scheme %i: the page says whoever made the keys could forge a proof and take the prizes",
    async (scheme) => {
      await open({ scheme });
      await waitFor(() =>
        expect(document.body.textContent).toMatch(
          /Whoever made them could forge a proof and take the prizes/,
        ),
      );
      expect(document.body.textContent).toMatch(/for devnet only/);
    },
  );

  it("a commit-reveal bounty carries no such warning", async () => {
    await open({ mode: "commit-reveal" });
    await waitFor(() => expect(document.body.textContent).toMatch(/Commit/));
    expect(document.body.textContent).not.toMatch(/forge a proof/);
  });

  it("scheme 5 (STARK): it has no keys at all, so the page carries no one-party warning", async () => {
    await open({ scheme: 5 });
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /Prove and submit/ })).not.toBeNull(),
    );
    expect(document.body.textContent).not.toMatch(/forge a proof/);
  });

  it("scheme 4 (PLONK): its keys are not from one party, so the page carries no such warning", async () => {
    await open({ scheme: 4 });
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /Prove and submit/ })).not.toBeNull(),
    );
    expect(document.body.textContent).not.toMatch(/forge a proof|Whoever made them/);
  });

  it('scheme 4 (PLONK): the page says in its place that the verifier is unaudited and that the scheme is for devnet only (15.16 "What clients say")', async () => {
    await open({ scheme: 4 });
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /Prove and submit/ })).not.toBeNull(),
    );
    const text = document.body.textContent ?? "";
    expect(text).toMatch(/nobody outside it has audited|unaudited/i);
    expect(text).toMatch(/devnet only/i);
    expect(document.querySelectorAll('[data-warning="unaudited-verifier"]').length).toBeGreaterThan(
      0,
    );
  });

  it('scheme 5 (STARK): the page says the verifier is unaudited and for devnet only, and names its 81 proven bits (15.17 "What clients say")', async () => {
    await open({ scheme: 5 });
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /Prove and submit/ })).not.toBeNull(),
    );
    const text = document.body.textContent ?? "";
    expect(text).toMatch(/nobody outside it has audited|unaudited/i);
    expect(text).toMatch(/devnet only/i);
    expect(text).toMatch(/\b81\b[^.]*bits|bits[^.]*\b81\b/i);
    expect(document.querySelectorAll('[data-warning="unaudited-verifier"]').length).toBeGreaterThan(
      0,
    );
  });

  it.each([1, 2, 3])(
    "scheme %i: the page carries no unaudited-verifier warning, which is for PLONK and the STARK alone",
    async (scheme) => {
      await open({ scheme });
      await waitFor(() =>
        expect(screen.queryByRole("button", { name: /Prove and submit/ })).not.toBeNull(),
      );
      expect(document.querySelector('[data-warning="unaudited-verifier"]')).toBeNull();
    },
  );

  it("a commit-reveal bounty carries no unaudited-verifier warning", async () => {
    await open({ mode: "commit-reveal" });
    await waitFor(() => expect(document.body.textContent).toMatch(/Commit/));
    expect(document.querySelector('[data-warning="unaudited-verifier"]')).toBeNull();
  });

  it("the retired preview id 65002 is no scheme: its page says it cannot be solved here", async () => {
    // The gateway refuses to create one, so a bounty that names it is made by changing a valid one.
    await open({
      mutate: (bounty) => {
        bounty.scheme = 65_002;
      },
    });
    await waitFor(() => expect(document.querySelector("[data-scheme-unsupported]")).not.toBeNull());
    expect(screen.queryByRole("button", { name: /Prove and submit/ })).toBeNull();
  });
});

describe("solving", () => {
  it("shows the Prove with menu with the bounty's scheme alone, no commit, no reveal and no claim", async () => {
    await open({ scheme: 2 });
    await waitFor(() => expect(document.querySelector("[data-prove-with]")).not.toBeNull());
    expect(document.querySelectorAll("[data-prove-with] [data-scheme]")).toHaveLength(1);
    expect(document.querySelector("[data-scheme=groth16-gnark]")).not.toBeNull();
    expect(screen.queryByRole("button", { name: /^Commit solution$/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Reveal/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Claim/ })).toBeNull();
  });

  it("checks the board before proving: an empty board is refused and nothing starts", async () => {
    await open();
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /Prove and submit/ })).not.toBeNull(),
    );
    await act(async () => {
      fireEvent.click(prove());
    });
    await new Promise((r) => setTimeout(r, 100));
    expect(started).toEqual([]);
  });

  it("a second press while the proof runs starts nothing: one operation, one transaction, one win", async () => {
    const { made } = await open();
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /Prove and submit/ })).not.toBeNull(),
    );
    await fillSolution();
    await act(async () => {
      fireEvent.click(prove());
      fireEvent.click(prove());
      fireEvent.click(prove());
    });
    await waitFor(() => expect(outcomes).toEqual(["succeeded"]), { timeout: 20_000 });
    expect(started).toHaveLength(1);
    expect(gw.world.bounties.get(made.bounty)?.winnersLen).toBe(1);
    expect(gw.world.winnerRecords.size).toBeGreaterThan(0);
  }, 40_000);

  it("cancelling while the proof is made sends nothing, and the page goes back to offering the proof", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { made } = await open({ gate });
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /Prove and submit/ })).not.toBeNull(),
    );
    await fillSolution();
    await act(async () => {
      fireEvent.click(prove());
    });
    await waitFor(() => expect(document.querySelector('[data-proving="running"]')).not.toBeNull());
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Cancel the proof/ }));
    });
    release();
    await waitFor(() => expect(outcomes).toEqual(["cancelled"]), { timeout: 10_000 });
    const [op] = started;
    expect(op).toBeDefined();
    expect(sentFor.has(op as string)).toBe(false);
    expect(gw.world.bounties.get(made.bounty)?.winnersLen).toBe(0);
    expect(document.body.textContent).not.toMatch(/outcome is not known/i);
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /Prove and submit/ })).not.toBeNull(),
    );
    // The proof can be asked for again.
    expect(prove().getAttribute("aria-busy")).toBeNull();
  }, 40_000);

  it("another account that presses while the first account's proof is still being sent is told so, and nothing starts", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { rendered, BountyScreen, view, creator } = await open({ gate });
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /Prove and submit/ })).not.toBeNull(),
    );
    await fillSolution();
    await act(async () => {
      fireEvent.click(prove());
    });
    await waitFor(() => expect(document.querySelector('[data-proving="running"]')).not.toBeNull());
    // The person chooses the other account on the same page; the first one's call is still open.
    hold.signer = creator;
    await act(async () => {
      rendered.rerender(<BountyScreen view={view} />);
    });
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /Prove and submit/ })).not.toBeNull(),
    );
    await fillSolution();
    await act(async () => {
      fireEvent.click(prove());
    });
    await waitFor(() =>
      expect(document.body.textContent).toContain(
        "An action of the other account is still running.",
      ),
    );
    expect(started).toHaveLength(0);
    release();
    // Only the first account's call goes on, and it ends as cancelled: its prover was stopped when
    // the account changed. The second account's press made no run of its own.
    await waitFor(() => expect(outcomes).toEqual(["cancelled"]), { timeout: 20_000 });
    expect(started).toHaveLength(1);
  }, 40_000);

  // Spec 8 "Solving": leaving the page cancels a proof only until it is made. After that its
  // transaction is sent anyway, so that a prize the proof earned is not lost.
  it.each([
    ["is being made", "step.started", "cancelled", 0],
    ["is made", "proof.generated", "succeeded", 1],
  ] as const)(
    "leaving the page while the proof %s (event %s): the call ends as %s, winners paid: %i",
    async (_when, eventType, outcome, wins) => {
      const { made } = await open();
      await waitFor(() =>
        expect(screen.queryByRole("button", { name: /Prove and submit/ })).not.toBeNull(),
      );
      await fillSolution();
      let left = false;
      gw.subscribe((e) => {
        if (left || e.type !== eventType) return;
        if (e.type === "step.started" && e.step !== "prove" && e.step !== "load-prover") return;
        left = true;
        queueMicrotask(() => cleanup());
      });
      await act(async () => {
        fireEvent.click(prove());
      });
      await waitFor(() => expect(outcomes).toEqual([outcome]), { timeout: 20_000 });
      expect(left).toBe(true);
      expect(gw.world.bounties.get(made.bounty)?.winnersLen).toBe(wins);
      expect(sentFor.has(started[0] as string)).toBe(wins === 1);
    },
    40_000,
  );

  it("after the win the page lists the winner, says it was paid and offers no other proof", async () => {
    const { solver } = await open();
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /Prove and submit/ })).not.toBeNull(),
    );
    await fillSolution();
    await act(async () => {
      fireEvent.click(prove());
    });
    await waitFor(() => expect(outcomes).toEqual(["succeeded"]), { timeout: 20_000 });
    await waitFor(() => expect(document.querySelector("[data-prove-result=paid]")).not.toBeNull(), {
      timeout: 10_000,
    });
    const short = `${solver.address.slice(0, 4)}…${solver.address.slice(-4)}`;
    await waitFor(() => expect(document.body.textContent).toContain(short), { timeout: 10_000 });
    expect(document.querySelector("[data-prove-result=paid]")?.textContent).toMatch(
      /proving|stub|paid/i,
    );
    await waitFor(
      () => expect(screen.queryByRole("button", { name: /Prove and submit/ })).toBeNull(),
      {
        timeout: 10_000,
      },
    );
  }, 60_000);

  it("keeps the solution nowhere: not in the solution store, not in localStorage or sessionStorage, not in the address", async () => {
    const { solver, made } = await open();
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /Prove and submit/ })).not.toBeNull(),
    );
    await fillSolution();
    await act(async () => {
      fireEvent.click(prove());
    });
    await waitFor(() => expect(outcomes).toEqual(["succeeded"]), { timeout: 20_000 });
    expect(await store.entries(made.bounty, solver.address)).toEqual([]);
    expect(await store.list(solver.address)).toEqual([]);
    const digits = [...PUZ.solution].join("");
    const dump = (s: Storage) =>
      Array.from(
        { length: s.length },
        (_, i) => `${s.key(i)}=${s.getItem(s.key(i) as string)}`,
      ).join("\n");
    expect(dump(window.localStorage)).not.toContain(digits);
    expect(dump(window.sessionStorage)).not.toContain(digits);
    expect(window.location.href).not.toContain(digits);
    expect(
      JSON.stringify(gw.recentEvents(), (_k, v) =>
        typeof v === "bigint" ? String(v) : v instanceof Uint8Array ? [...v].join("") : v,
      ),
    ).not.toContain(digits);
  }, 60_000);
});

describe("a bounty whose scheme this app has no prover for", () => {
  it("is shown and not offered for solving: the page says it cannot be solved here, with the id", async () => {
    await open({ mutate: (b) => (b.scheme = 9) });
    await waitFor(() =>
      expect(document.querySelector('[data-scheme-unsupported="9"]')).not.toBeNull(),
    );
    expect(document.body.textContent).toMatch(/scheme 9/);
    expect(document.body.textContent).toMatch(/cannot be solved here/);
    expect(screen.queryByRole("button", { name: /Prove and submit/ })).toBeNull();
  });

  it("its creator can still close it after the expiry, taking back the prizes", async () => {
    const { made, creator } = await open({ mutate: (b) => (b.scheme = 9) });
    await gw.simulation.jumpTo(made.bounty, "expiry");
    const closed = await gw.closeBounty({ bounty: made.bounty }, { signer: creator });
    expect(closed.closed).toBe(true);
    expect(gw.world.bounties.has(made.bounty)).toBe(false);
  });
});
