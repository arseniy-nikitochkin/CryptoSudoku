/**
 * The network switch (spec 8 "A network switch offers the simulation and the
 * devnet preview"): both networks can be chosen, devnet is tagged as a
 * preview and says what that means, and the choice is remembered in this
 * browser. Nothing here sends a request: the RPC is mocked and asserted idle.
 */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getNetwork, NETWORK_OPTIONS, selectNetwork } from "../../src/features/wallet/gateway.ts";
import { NetworkSwitch } from "../../src/layout/NetworkSwitch.tsx";
import { installMockRpc, type MockRpc } from "../helpers/devnetRpc.ts";

let rpc: MockRpc;
beforeEach(() => {
  rpc = installMockRpc();
});
afterEach(() => {
  cleanup();
  selectNetwork("simulation");
  window.localStorage.clear();
  rpc.restore();
});

function radio(value: string): HTMLInputElement {
  const found = document.querySelector<HTMLInputElement>(`input[value=${value}]`);
  if (!found) throw new Error(`no ${value} radio`);
  return found;
}

describe("NetworkSwitch", () => {
  it("shows both networks, the simulation chosen, and devnet selectable as a preview", () => {
    render(<NetworkSwitch />);
    const group = screen.getByRole("radiogroup", { name: "Network" });
    const radios = group.querySelectorAll<HTMLInputElement>("input[type=radio]");
    expect([...radios].map((r) => r.value)).toEqual(["simulation", "devnet"]);
    const [simulation, devnet] = [...radios];
    expect(simulation?.checked).toBe(true);
    expect(simulation?.disabled).toBe(false);
    expect(devnet?.checked).toBe(false);
    expect(devnet?.disabled).toBe(false);
    expect(group.textContent).toContain("Simulated chain");
    expect(group.textContent).toContain("Devnet");
    expect(group.textContent?.toLowerCase()).toContain("preview");
    expect(group.textContent?.toLowerCase()).not.toContain("soon");
  });

  it("devnet carries the preview note, which its radio is described by", () => {
    render(<NetworkSwitch />);
    const reasonId = radio("devnet").getAttribute("aria-describedby");
    expect(reasonId).toBeTruthy();
    const note = document.getElementById(reasonId ?? "")?.textContent ?? "";
    expect(note).toContain("preview");
    expect(note).toContain("does not act on devnet yet");
    expect(note).toContain("nothing is sent");
    // The simulation has no such note.
    expect(radio("simulation").getAttribute("aria-describedby")).toBeNull();
  });

  it("clicking devnet selects it, remembers it, and sends nothing", () => {
    render(<NetworkSwitch />);
    fireEvent.click(radio("devnet"));
    expect(getNetwork()).toBe("devnet");
    expect(radio("devnet").checked).toBe(true);
    expect(radio("simulation").checked).toBe(false);
    expect(window.localStorage.getItem("sudoku-bounty:network")).toBe("devnet");
    expect(rpc.calls).toEqual([]);
  });

  it("clicking the simulation again returns to it and forgets the choice", () => {
    render(<NetworkSwitch />);
    fireEvent.click(radio("devnet"));
    fireEvent.click(radio("simulation"));
    expect(getNetwork()).toBe("simulation");
    expect(radio("simulation").checked).toBe(true);
    expect(window.localStorage.getItem("sudoku-bounty:network")).toBeNull();
  });
});

describe("selectNetwork", () => {
  it("selects devnet without throwing", () => {
    expect(() => selectNetwork("devnet")).not.toThrow();
    expect(getNetwork()).toBe("devnet");
  });

  it("the options offer both networks, devnet as a preview that says what it is", () => {
    const devnet = NETWORK_OPTIONS.find((o) => o.network === "devnet");
    expect(devnet).toMatchObject({ available: true, tag: "preview" });
    expect(devnet?.reason).toContain("does not act on devnet yet");
    expect(NETWORK_OPTIONS.find((o) => o.network === "simulation")).toMatchObject({
      available: true,
      reason: null,
    });
  });

  it("selecting the simulation again is allowed and changes nothing", () => {
    expect(() => selectNetwork("simulation")).not.toThrow();
    expect(getNetwork()).toBe("simulation");
  });
});
