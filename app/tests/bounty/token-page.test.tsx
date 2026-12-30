/**
 * Tokens on the bounty's page (spec 8 "Tokens"): a mint that is not well known
 * is shown by its whole address, with a button that copies exactly that address,
 * and the prize is marked as being in a token that is not well known. A
 * shortened address can be imitated, so two mints with the same first and last
 * four characters must be told apart on the page and in the warning. Nothing of
 * this for SOL. And the creator's note about the rent of a winner's token
 * account (spec 8 "Warnings", creator mode).
 */

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Address, Signer } from "../../src/chain/index.ts";
import { solved } from "../helpers/boards.ts";
import { lookalike } from "../helpers/lookalike.ts";
import { addMint, boot, createInput, type Puzzle, type Sim } from "../helpers/sim.ts";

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
vi.mock("../../src/features/wallet/signer.ts", () => ({
  useSigner: () => hold.signer,
  chooseDemoKey: () => Promise.resolve(hold.signer),
}));
vi.mock("../../src/sudoku/engine-client.ts", () => ({
  EngineCancelledError: class extends Error {},
  getSudokuEngine: () => ({ prewarm: async () => {}, solve: async () => ({ status: "gave-up" }) }),
}));

const { BountyScreen } = await import("../../src/features/bounty/BountyScreen.tsx");

let sim: Sim;
let creator: Signer;
const writes: string[] = [];
beforeEach(async () => {
  sim = await boot();
  creator = await sim.signer();
  hold.gateway = sim.gw;
  hold.signer = creator;
  writes.length = 0;
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        writes.push(text);
      },
    },
  });
});
afterEach(() => {
  cleanup();
  sim.gw.dispose();
});

const PUZZLE: Puzzle = { box: 2, givens: new Uint8Array(16), solution: solved(2, 3) };

let boards = 0;
async function tokenBounty(mint: Address, wellKnown = false) {
  await sim.gw.simulation.mintTestTokens(creator.address, mint, 100_000_000n);
  // A board of its own each time, so that no warning about the same board is shown (it holds a link).
  const givens = new Uint8Array(16);
  givens[0] = 1 + (boards++ % 4);
  const made = await sim.gw.createBounty(
    createInput(PUZZLE, { givens, prize: { mint, perWinner: 1_000_000n } }),
    { signer: creator },
  );
  const view = await sim.gw.getBounty(made.bounty);
  if (!view) throw new Error("no bounty");
  expect(view.asset.kind === "sol" ? null : view.asset.wellKnown).toBe(wellKnown);
  return view;
}

const prizeArea = () =>
  document.querySelector("[data-prize]")?.parentElement?.parentElement?.textContent ?? "";
/** The page's text without the list of warnings: the address must be on the page itself, not only in a warning. */
const pageText = (): string => {
  const copy = document.body.cloneNode(true) as HTMLElement;
  for (const list of copy.querySelectorAll("[data-warnings]")) list.remove();
  return copy.textContent ?? "";
};
const copyButtons = () => screen.queryAllByRole("button", { name: /copy/i });

/** Presses each copy button in turn and returns what each wrote to the clipboard. */
async function whatTheButtonsCopy(): Promise<string[]> {
  const out: string[] = [];
  for (const button of copyButtons()) {
    writes.length = 0;
    await act(async () => {
      fireEvent.click(button);
    });
    out.push(...writes);
  }
  return out;
}

describe("a token that is not well known", () => {
  it("shows the whole mint address on the page and a button that copies exactly it", async () => {
    const mint = addMint(sim, { program: "spl-token", symbol: "RUG" });
    const view = await tokenBounty(mint.address);
    render(<BountyScreen view={view} />);
    await waitFor(() => expect(document.querySelector("[data-prize]")).not.toBeNull());
    expect(pageText()).toContain(mint.address);
    expect(await whatTheButtonsCopy()).toContain(mint.address);
  });

  it("marks the prize as being in a token that is not well known", async () => {
    const mint = addMint(sim, { program: "spl-token", symbol: "RUG" });
    const view = await tokenBounty(mint.address);
    render(<BountyScreen view={view} />);
    await waitFor(() => expect(document.querySelector("[data-prize]")).not.toBeNull());
    expect(prizeArea()).toMatch(/not well.known/i);
  });

  it("shows the token's own symbol only as the prize unit, never in place of the address", async () => {
    const mint = addMint(sim, { program: "token-2022", symbol: "USDC", name: "USD Coin" });
    const view = await tokenBounty(mint.address);
    render(<BountyScreen view={view} />);
    await waitFor(() => expect(document.querySelector("[data-prize]")).not.toBeNull());
    expect(pageText()).toContain(mint.address);
    expect(prizeArea()).toMatch(/not well.known/i);
  });

  it("the warning about the token names the whole address as well", async () => {
    const mint = addMint(sim, { program: "spl-token", symbol: "RUG" });
    const view = await tokenBounty(mint.address);
    render(<BountyScreen view={view} />);
    await waitFor(() =>
      expect(document.querySelector("[data-warning=not-well-known]")).not.toBeNull(),
    );
    expect(document.querySelector("[data-warning=not-well-known]")?.textContent).toContain(
      mint.address,
    );
  });
});

describe("two mints with the same first and last four characters", () => {
  async function pair() {
    const first = addMint(sim, { program: "spl-token", symbol: "AAA" });
    const second = addMint(sim, {
      program: "spl-token",
      symbol: "AAA",
      address: lookalike(first.address),
    });
    expect(second.address).not.toBe(first.address);
    expect(second.address.slice(0, 4)).toBe(first.address.slice(0, 4));
    expect(second.address.slice(-4)).toBe(first.address.slice(-4));
    return { first, second };
  }

  it("are told apart on the page: each page shows its own whole address and copies it, and not the other", async () => {
    const { first, second } = await pair();
    for (const [mine, theirs] of [
      [first.address, second.address],
      [second.address, first.address],
    ] as const) {
      const view = await tokenBounty(mine);
      const shown = render(<BountyScreen view={view} />);
      await waitFor(() => expect(document.querySelector("[data-prize]")).not.toBeNull());
      expect(pageText()).toContain(mine);
      expect(pageText()).not.toContain(theirs);
      const copied = await whatTheButtonsCopy();
      expect(copied).toContain(mine);
      expect(copied).not.toContain(theirs);
      shown.unmount();
    }
  });

  it("are told apart in the warning", async () => {
    const { first, second } = await pair();
    const texts: string[] = [];
    for (const mint of [first.address, second.address]) {
      const view = await tokenBounty(mint);
      const shown = render(<BountyScreen view={view} />);
      await waitFor(() =>
        expect(document.querySelector("[data-warning=not-well-known]")).not.toBeNull(),
      );
      texts.push(document.querySelector("[data-warning=not-well-known]")?.textContent ?? "");
      shown.unmount();
    }
    expect(texts[0]).toContain(first.address);
    expect(texts[0]).not.toContain(second.address);
    expect(texts[1]).toContain(second.address);
    expect(texts[1]).not.toContain(first.address);
  });
});

describe("a well-known token and SOL", () => {
  it("SOL: no mint address, no copy button, no mark", async () => {
    const made = await sim.gw.createBounty(createInput(PUZZLE), { signer: creator });
    const view = await sim.gw.getBounty(made.bounty);
    if (!view) throw new Error("no bounty");
    render(<BountyScreen view={view} />);
    await waitFor(() => expect(document.querySelector("[data-prize]")).not.toBeNull());
    expect(prizeArea()).not.toMatch(/well.known/i);
    expect(prizeArea()).not.toMatch(/mint/i);
    expect(copyButtons()).toHaveLength(0);
    expect(document.querySelector("[data-warning=not-well-known]")).toBeNull();
  });

  it("a well-known token is not marked and has no warning that it is not well known", async () => {
    const mint = addMint(sim, { program: "spl-token", symbol: "GOOD", wellKnown: true });
    const view = await tokenBounty(mint.address, true);
    render(<BountyScreen view={view} />);
    await waitFor(() => expect(document.querySelector("[data-prize]")).not.toBeNull());
    expect(prizeArea()).not.toMatch(/not well.known/i);
    expect(document.querySelector("[data-warning=not-well-known]")).toBeNull();
  });
});

describe("paying another winner (creator's page)", () => {
  /** One prize, two solvers: the one that committed second wins above the winner count and is not paid by its reveal. */
  async function unpaidWinner(prize: { mint: Address } | null) {
    const a = await sim.signer();
    const b = await sim.signer();
    const solution = PUZZLE.solution;
    if (prize) await sim.gw.simulation.mintTestTokens(creator.address, prize.mint, 100_000_000n);
    const made = await sim.gw.createBounty(
      createInput(PUZZLE, {
        winners: 1,
        prize: prize
          ? { mint: prize.mint, perWinner: 1_000_000n }
          : { asset: "SOL", perWinner: 1_000_000_000n },
      }),
      { signer: creator },
    );
    await sim.gw.commit({ bounty: made.bounty, solution }, { signer: a });
    await sim.gw.commit({ bounty: made.bounty, solution }, { signer: b });
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-opens");
    await sim.gw.reveal({ bounty: made.bounty }, { signer: b });
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-deadline");
    await sim.gw.closeBounty({ bounty: made.bounty }, { signer: creator });
    const view = await sim.gw.getBounty(made.bounty);
    if (!view) throw new Error("no bounty");
    expect(view.status.creatorAction).toMatchObject({ kind: "pay-winners" });
    return view;
  }

  it("on a token bounty says that the payer pays the rent of a winner's token account that is missing", async () => {
    const mint = addMint(sim, { program: "spl-token", symbol: "RUG" });
    const view = await unpaidWinner({ mint: mint.address });
    render(<BountyScreen view={view} />);
    await waitFor(() =>
      expect(document.querySelector("[data-creator=pay-winners]")).not.toBeNull(),
    );
    const said = document.querySelector("[data-creator=pay-winners]")?.textContent ?? "";
    expect(said).toMatch(/rent/i);
    expect(said).toMatch(/token account/i);
    expect(said).toMatch(/\byou\b/i);
  });

  it("on a SOL bounty says nothing of it", async () => {
    const view = await unpaidWinner(null);
    render(<BountyScreen view={view} />);
    await waitFor(() =>
      expect(document.querySelector("[data-creator=pay-winners]")).not.toBeNull(),
    );
    expect(document.querySelector("[data-creator=pay-winners]")?.textContent).not.toMatch(
      /rent|token account/i,
    );
  });
});
