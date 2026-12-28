/**
 * `ErrorState` in the devnet preview (spec 8): a read the preview does not make
 * (`NotWiredError`) is not a failure to retry; it gets the preview's
 * not-acting state, named for the screen, with the way back to the simulated
 * chain. Any other error keeps its own state and its retry.
 */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { settle } from "../helpers/app.tsx";
import { installMockRpc, type MockRpc } from "../helpers/devnetRpc.ts";

let rpc: MockRpc;
beforeEach(() => {
  vi.resetModules();
  window.localStorage.clear();
  rpc = installMockRpc();
});
afterEach(async () => {
  // Leaving devnet releases its gateway through a lazy import: let it finish.
  await settle(60);
  cleanup();
  rpc.restore();
  window.localStorage.clear();
});

async function modules() {
  const [{ ErrorState }, errors, gateway] = await Promise.all([
    import("../../src/features/bounty/ErrorState.tsx"),
    import("../../src/chain/errors.ts"),
    import("../../src/features/wallet/gateway.ts"),
  ]);
  return { ErrorState, ...errors, ...gateway };
}

describe("ErrorState with a read the preview does not make", () => {
  it("shows the not-acting state under the screen's name, with no retry", async () => {
    const { ErrorState, NotWiredError, selectNetwork } = await modules();
    selectNetwork("devnet");
    const onRetry = vi.fn();
    render(
      <ErrorState error={new NotWiredError("listBounties")} onRetry={onRetry} name="bounties" />,
    );
    const state = document.querySelector('[data-empty="bounties-devnet-preview"]');
    expect(state).not.toBeNull();
    expect(state?.textContent).toContain("This version of the app does not act on devnet yet");
    expect(state?.textContent).toContain("Bounties are not read on devnet in this preview");
    expect(screen.queryByRole("button", { name: /Try again/ })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(onRetry).not.toHaveBeenCalled();
  });

  it("names the state 'page' when the screen gave no name, and says what the screen shows", async () => {
    const { ErrorState, NotWiredError } = await modules();
    render(
      <ErrorState error={new NotWiredError("getBounty")} onRetry={() => {}} what="This bounty" />,
    );
    const state = document.querySelector('[data-empty="page-devnet-preview"]');
    expect(state?.textContent).toContain("This bounty are not read on devnet in this preview");
  });

  it("is chosen by the error's kind, not its class", async () => {
    const { ErrorState, ChainError } = await modules();
    render(
      <ErrorState
        error={new ChainError({ kind: "not-wired", waitsFor: ["M7", "M8"], action: "commit" })}
        onRetry={() => {}}
        name="bounty"
      />,
    );
    expect(document.querySelector('[data-empty="bounty-devnet-preview"]')).not.toBeNull();
  });

  it("its button switches back to the simulated chain, and forgets the devnet choice", async () => {
    const { ErrorState, NotWiredError, selectNetwork, getNetwork } = await modules();
    selectNetwork("devnet");
    expect(window.localStorage.getItem("sudoku-bounty:network")).toBe("devnet");
    render(<ErrorState error={new NotWiredError("listBounties")} onRetry={() => {}} name="x" />);
    fireEvent.click(screen.getByRole("button", { name: "Switch to the simulated chain" }));
    expect(getNetwork()).toBe("simulation");
    expect(window.localStorage.getItem("sudoku-bounty:network")).toBeNull();
  });
});

describe("ErrorState with any other error", () => {
  it("keeps its alert and its retry, and is not the not-acting state", async () => {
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
    expect(document.querySelector('[data-empty$="-devnet-preview"]')).toBeNull();
    expect(document.querySelector('[data-empty="bounties-error"]')).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Try again/ }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
