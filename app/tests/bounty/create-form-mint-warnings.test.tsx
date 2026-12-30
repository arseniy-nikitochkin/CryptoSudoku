/**
 * The creator's form shows the warnings about the mint it is about to deposit
 * (spec 8 "Warnings" and "Tokens"): a freeze authority, a close authority, and
 * a mint that is not well known, the last with its whole address so that a
 * lookalike can be told apart. A well-known mint with none of these shows none.
 */

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Address } from "../../src/chain/index.ts";
import { lookalike } from "../helpers/lookalike.ts";
import { addMint, boot, type Sim } from "../helpers/sim.ts";

const hold = vi.hoisted(() => ({ gateway: null as unknown, signer: null as unknown }));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => async () => {},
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
  knownSolution: () => null,
  getSudokuEngine: () => ({ prewarm: () => {}, solve: async () => ({ status: "gave-up" }) }),
}));

const { CreateForm } = await import("../../src/features/bounty/CreateForm.tsx");

let sim: Sim;
beforeEach(async () => {
  sim = await boot();
  hold.gateway = sim.gw;
  hold.signer = await sim.signer();
});
afterEach(() => {
  cleanup();
  sim.gw.dispose();
});

const ISSUER = "SysvarC1ock11111111111111111111111111111111" as Address;

/** Opens the form, chooses "another token" and types the mint address. */
async function typeMint(mint: Address) {
  render(<CreateForm boxSide={2} cells={new Uint8Array(16)} />);
  await act(async () => {
    fireEvent.change(screen.getByLabelText("Asset"), { target: { value: "custom" } });
  });
  await act(async () => {
    fireEvent.change(screen.getByPlaceholderText("Token mint address"), {
      target: { value: mint },
    });
  });
}
const warning = (kind: string) => document.querySelector(`[data-warning=${kind}]`);

describe("the create form's warnings about a mint", () => {
  it("a mint with a freeze authority", async () => {
    const mint = addMint(sim, { program: "spl-token", symbol: "FRZ", freezeAuthority: ISSUER });
    await typeMint(mint.address);
    await waitFor(() => expect(warning("freeze-authority")).not.toBeNull());
    expect(warning("freeze-authority")?.textContent).toMatch(/freeze/i);
    expect(warning("close-authority")).toBeNull();
  });

  it("a mint with a close authority", async () => {
    const mint = addMint(sim, { program: "token-2022", symbol: "CLS", closeAuthority: ISSUER });
    await typeMint(mint.address);
    await waitFor(() => expect(warning("close-authority")).not.toBeNull());
    expect(warning("close-authority")?.textContent).toMatch(/close authority/i);
    expect(warning("freeze-authority")).toBeNull();
  });

  it("a mint that is not well known, with its whole address", async () => {
    const mint = addMint(sim, { program: "spl-token", symbol: "RUG" });
    await typeMint(mint.address);
    await waitFor(() => expect(warning("not-well-known")).not.toBeNull());
    expect(warning("not-well-known")?.textContent).toContain(mint.address);
  });

  it("two mints with the same first and last four characters are told apart in the form's warning", async () => {
    const first = addMint(sim, { program: "spl-token", symbol: "AAA" });
    const second = addMint(sim, {
      program: "spl-token",
      symbol: "AAA",
      address: lookalike(first.address),
    });
    await typeMint(second.address);
    await waitFor(() => expect(warning("not-well-known")).not.toBeNull());
    const said = warning("not-well-known")?.textContent ?? "";
    expect(said).toContain(second.address);
    expect(said).not.toContain(first.address);
  });

  it("a well-known mint with no authority shows none of the three", async () => {
    const mint = addMint(sim, { program: "spl-token", symbol: "GOOD", wellKnown: true });
    await typeMint(mint.address);
    await waitFor(() => expect(document.body.textContent).toContain("GOOD"));
    expect(warning("freeze-authority")).toBeNull();
    expect(warning("close-authority")).toBeNull();
    expect(warning("not-well-known")).toBeNull();
  });

  it("SOL shows none of them", async () => {
    render(<CreateForm boxSide={2} cells={new Uint8Array(16)} />);
    await waitFor(() => expect(screen.queryByLabelText("Asset")).not.toBeNull());
    expect(document.querySelector("[data-warnings]")).toBeNull();
  });
});
