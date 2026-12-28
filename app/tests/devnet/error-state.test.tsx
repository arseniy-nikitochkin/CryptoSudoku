/**
 * `ErrorState` on devnet (spec 8 "Devnet"): a read that fails keeps its own
 * state, written from the error in plain words, with its name and its retry.
 * Proof mode is not offered on devnet (`not-wired`): the state says so, by the
 * error's kind and not its class, and never calls it a preview. The way back to
 * the simulation, and the retry of an endpoint that did not answer, belong to
 * `EndpointState`.
 */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { settle } from "../helpers/app.tsx";
import { installMockRpc, type MockRpc, OTHER_GENESIS } from "../helpers/devnetRpc.ts";

let rpc: MockRpc;
beforeEach(() => {
  vi.resetModules();
  window.localStorage.clear();
  rpc = installMockRpc();
});
afterEach(async () => {
  await settle(60);
  cleanup();
  rpc.restore();
  window.localStorage.clear();
});

async function modules() {
  const [{ ErrorState }, errors, gateway, { EndpointState }, endpoint] = await Promise.all([
    import("../../src/features/bounty/ErrorState.tsx"),
    import("../../src/chain/errors.ts"),
    import("../../src/features/wallet/gateway.ts"),
    import("../../src/features/devnet/EndpointState.tsx"),
    import("../../src/features/devnet/endpoint.ts"),
  ]);
  return { ErrorState, EndpointState, endpoint, ...errors, ...gateway };
}

describe("ErrorState with an error that is about proof mode", () => {
  it("says that proof mode is not offered on devnet, with its name, and never says preview", async () => {
    const { ErrorState, NotWiredError } = await modules();
    render(
      <ErrorState error={new NotWiredError("proveAndSubmit")} onRetry={() => {}} name="bounty" />,
    );
    const state = document.querySelector('[data-empty="bounty-error"]');
    expect(state?.textContent).toContain("Proof mode is not offered on devnet");
    expect(state?.textContent).toContain("NotWiredError");
    expect(state?.textContent).not.toMatch(
      /preview|does not act on devnet yet|not read on devnet/i,
    );
  });

  it("is chosen by the error's kind, not its class", async () => {
    const { ErrorState, ChainError } = await modules();
    render(
      <ErrorState
        error={new ChainError({ kind: "not-wired", action: "commit" })}
        onRetry={() => {}}
        name="bounty"
      />,
    );
    expect(document.querySelector('[data-empty="bounty-error"]')?.textContent).toContain(
      "Proof mode is not offered on devnet",
    );
  });
});

describe("ErrorState with any other error", () => {
  it("keeps its alert and its retry", async () => {
    const { ErrorState, ChainError } = await modules();
    const onRetry = vi.fn();
    render(
      <ErrorState
        error={
          new ChainError({
            kind: "network",
            reason: "unreachable",
            raw: "Failed to fetch",
            txId: null,
            mayHaveLanded: false,
          })
        }
        onRetry={onRetry}
        name="bounties"
        title="The open bounties could not be read"
      />,
    );
    expect(document.querySelector('[data-empty="bounties-error"]')).not.toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("could not be reached");
    fireEvent.click(screen.getByRole("button", { name: /Try again/ }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe("EndpointState", () => {
  it("its button switches back to the simulated chain, and devnet is no longer the remembered choice", async () => {
    const { EndpointState, endpoint, selectNetwork, getNetwork } = await modules();
    rpc.setGenesis(OTHER_GENESIS);
    selectNetwork("devnet");
    render(<EndpointState name="x" />);
    await endpoint.checkDevnetEndpoint();
    fireEvent.click(await screen.findByRole("button", { name: "Switch to the simulated chain" }));
    expect(getNetwork()).toBe("simulation");
    expect(window.localStorage.getItem("sudoku-bounty:network")).not.toBe("devnet");
  });

  it("with the endpoint unreachable offers a retry as well, and renders nothing once devnet is confirmed", async () => {
    const { EndpointState, endpoint, selectNetwork } = await modules();
    rpc.unreachable = true;
    selectNetwork("devnet");
    render(<EndpointState name="x" />);
    await endpoint.checkDevnetEndpoint();
    expect(await screen.findByRole("button", { name: /Try again/ })).toBeTruthy();
    expect(document.body.textContent).toContain("Nothing is shown here");
    rpc.unreachable = false;
    fireEvent.click(screen.getByRole("button", { name: /Try again/ }));
    await vi.waitFor(() => expect(document.querySelector('[data-empty="x-endpoint"]')).toBeNull());
  });
});
