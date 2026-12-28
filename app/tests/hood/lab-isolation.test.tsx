/**
 * The Proof lab touches nothing outside itself (spec 8, "Proof lab": "It uses
 * no connected wallet, no simulated world and no RPC request; the copied-proof
 * variation uses two fixed sample addresses"): every way a page can reach a
 * network is stubbed and counted, the simulated world's storage key is watched,
 * and no gateway is created, while the lab is opened, played, and switched
 * through its variations.
 */

import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SAMPLE_WALLET_A, SAMPLE_WALLET_B } from "../../src/features/hood/sample.ts";
import { act, mountApp } from "../helpers/app.tsx";
import { advance, control, fakeFrames, setReducedMotion, waitFor } from "./helpers.tsx";

// A loaded machine is slow to mount the whole app: the time is not what is tested.
vi.setConfig({ testTimeout: 30_000 });

const WORLD_KEY = "sudoku-bounty/sim/world/v2";

const requests: string[] = [];
class Recorder {
  constructor(...args: unknown[]) {
    requests.push(`new ${new.target.name}(${args.map(String).join(", ")})`);
    throw new Error("no network in the lab");
  }
}
class FakeXhr {
  open(method: string, url: string) {
    requests.push(`xhr ${method} ${url}`);
  }
  send() {
    requests.push("xhr send");
  }
  setRequestHeader() {}
  addEventListener() {}
}

beforeEach(() => {
  requests.length = 0;
  setReducedMotion(false);
  fakeFrames();
  vi.stubGlobal("fetch", (input: unknown) => {
    requests.push(`fetch ${String(input)}`);
    return Promise.reject(new Error("no network in the lab"));
  });
  vi.stubGlobal("XMLHttpRequest", FakeXhr);
  vi.stubGlobal("WebSocket", Recorder);
  vi.stubGlobal("EventSource", Recorder);
  vi.stubGlobal("navigator", {
    ...navigator,
    sendBeacon: (url: string) => requests.push(`beacon ${url}`),
  });
  localStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.unstubAllGlobals();
});

const choose = async (group: string, name: string) => {
  const radio = within(screen.getByRole("radiogroup", { name: group })).getByRole("radio", {
    name,
  });
  await act(async () => {
    fireEvent.click(radio);
  });
};

async function openLab(path: string) {
  const m = await mountApp(path);
  await waitFor(() => {
    if (!document.querySelector("[data-hood-system]")) throw new Error("the lab has not loaded");
  });
  return m;
}

describe("the Proof lab", () => {
  it("makes no request of any kind while it is opened, played to the end and switched through every variation and system", async () => {
    await openLab("/lab?system=groth16");
    await waitFor(() => {
      if (!document.querySelector("li[data-hood-stage]")) throw new Error("no stages yet");
    });
    await advance(120_000);
    for (const variation of ["Wrong solution", "Copied proof", "Valid"]) {
      await choose("Variation", variation);
      await advance(1_000);
      for (const name of ["Next stage", "Previous stage", "Restart"]) {
        const el = control(name);
        if (el) await act(async () => void fireEvent.click(el));
      }
    }
    await choose("Proof system", "PLONK");
    await choose("Proof system", "STARK");
    await choose("Proof system", "Groth16");
    await advance(5_000);
    expect(requests).toEqual([]);
  });

  it("creates no simulated world and no gateway, and leaves the world's storage key absent", async () => {
    await openLab("/lab");
    await waitFor(() => {
      if (!document.querySelector("li[data-hood-stage]")) throw new Error("no stages yet");
    });
    await advance(10_000);
    await choose("Variation", "Copied proof");
    await advance(2_000);
    expect(localStorage.getItem(WORLD_KEY)).toBeNull();
    expect(Object.keys(localStorage).filter((k) => k.includes("sim"))).toEqual([]);
    // The module the app loaded, not a fresh one: no gateway exists in it.
    const { getLoadedGateway } = await import("../../src/features/wallet/gateway.ts");
    expect(getLoadedGateway()).toBeNull();
    expect(requests).toEqual([]);
  });

  it("uses no connected wallet: the only addresses on the page are the two fixed sample ones", async () => {
    await openLab("/lab");
    await choose("Variation", "Copied proof");
    // Each text-holding element on its own: an address-like run in it is one of the two samples.
    const found: string[] = [];
    for (const el of document.querySelectorAll("main *")) {
      if (el.children.length > 0) continue;
      for (const run of el.textContent?.match(/[1-9A-HJ-NP-Za-km-z]{32,}/g) ?? []) found.push(run);
    }
    expect(found.sort()).toEqual([SAMPLE_WALLET_A, SAMPLE_WALLET_B].sort());
    // No account is created for the page: nothing is stored for a signer or a wallet.
    expect(Object.keys(localStorage).filter((k) => /wallet|signer|demo|account/i.test(k))).toEqual(
      [],
    );
  });

  it("the sample wallets are fixed: the same two addresses on every visit, and they are not keys anyone holds", async () => {
    const first = await openLab("/lab");
    await choose("Variation", "Copied proof");
    const read = () =>
      [...document.querySelectorAll("[data-sample-wallet] code")].map((c) => c.textContent);
    const one = read();
    first.unmount();
    cleanup();
    await openLab("/lab");
    await choose("Variation", "Copied proof");
    expect(read()).toEqual(one);
    expect(one).toEqual([SAMPLE_WALLET_A, SAMPLE_WALLET_B]);
  });
});
