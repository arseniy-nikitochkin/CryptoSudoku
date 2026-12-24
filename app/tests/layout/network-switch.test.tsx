/**
 * The network switch (spec 8 "A network switch shows devnet as not yet
 * available"): devnet is shown, cannot be chosen, and says why; choosing it
 * through the module throws and changes nothing.
 */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { getNetwork, NETWORK_OPTIONS, selectNetwork } from "../../src/features/wallet/gateway.ts";
import { NetworkSwitch } from "../../src/layout/NetworkSwitch.tsx";

afterEach(cleanup);

describe("NetworkSwitch", () => {
  it("shows both networks, the simulation chosen and devnet marked soon", () => {
    render(<NetworkSwitch />);
    const group = screen.getByRole("radiogroup", { name: "Network" });
    const radios = group.querySelectorAll<HTMLInputElement>("input[type=radio]");
    expect([...radios].map((r) => r.value)).toEqual(["simulation", "devnet"]);
    const [simulation, devnet] = [...radios];
    expect(simulation?.checked).toBe(true);
    expect(simulation?.disabled).toBe(false);
    expect(devnet?.checked).toBe(false);
    expect(devnet?.disabled).toBe(true);
    expect(group.textContent).toContain("Simulated chain");
    expect(group.textContent).toContain("Devnet");
    expect(group.textContent).toContain("soon");
  });

  it("devnet carries its reason, which its radio is described by", () => {
    render(<NetworkSwitch />);
    const devnet = document.querySelector<HTMLInputElement>("input[value=devnet]");
    const reasonId = devnet?.getAttribute("aria-describedby");
    expect(reasonId).toBeTruthy();
    const reason = document.getElementById(reasonId ?? "");
    expect(reason?.textContent).toBe(
      "Devnet waits for the TypeScript SDK (M7) and the devnet deployment (M8).",
    );
    // The simulation has no such note.
    expect(
      document.querySelector("input[value=simulation]")?.getAttribute("aria-describedby"),
    ).toBeNull();
  });

  it("clicking devnet does not change the network", () => {
    render(<NetworkSwitch />);
    const devnet = document.querySelector<HTMLInputElement>("input[value=devnet]");
    if (!devnet) throw new Error("no devnet radio");
    fireEvent.click(devnet);
    expect(getNetwork()).toBe("simulation");
    expect(document.querySelector<HTMLInputElement>("input[value=simulation]")?.checked).toBe(true);
  });
});

describe("selectNetwork", () => {
  it("throws for devnet with the reason, and the network stays", () => {
    expect(() => selectNetwork("devnet")).toThrowError(
      "Devnet waits for the TypeScript SDK (M7) and the devnet deployment (M8).",
    );
    expect(getNetwork()).toBe("simulation");
  });

  it("the options say devnet is unavailable and the simulation is", () => {
    expect(NETWORK_OPTIONS.find((o) => o.network === "devnet")).toMatchObject({
      available: false,
    });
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
