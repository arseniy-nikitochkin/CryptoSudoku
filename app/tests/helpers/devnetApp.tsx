/**
 * Opens the whole app on devnet with a fake devnet gateway behind it
 * (`fakeDevnet.ts`) and the endpoint's JSON-RPC mocked (`devnetRpc.ts`). The
 * app's own reads (genesis hash, balance, rent minimum, clock) go to the mocked
 * `fetch`; everything else the screens ask of the chain goes to the fake, which
 * records it.
 */

import { cleanup, fireEvent, screen } from "@testing-library/react";
import { expect, vi } from "vitest";
import type { Address, Signer } from "../../src/chain/types.ts";
import { act, type Mounted, mountApp, until } from "./app.tsx";
import {
  DEVNET_GENESIS,
  ENOUGH,
  installMockRpc,
  type MockRpc,
  type MockRpcOptions,
} from "./devnetRpc.ts";
import { createFakeDevnet, type FakeDevnet } from "./fakeDevnet.ts";
import { createFakeIdb } from "./fakeIdb.ts";

/** Whole-app mounts load route chunks on first use, which is slow on a busy machine. */
vi.setConfig({ testTimeout: 30_000 });

export const NETWORK_KEY = "sudoku-bounty:network";

export interface OpenedDevnet {
  readonly fake: FakeDevnet;
  readonly rpc: MockRpc;
  readonly app: Mounted;
  /** How many times the app asked for the devnet gateway to be created. */
  created(): number;
}

let current: { rpc: MockRpc | null } = { rpc: null };

export interface OpenOptions {
  /** The fake to put behind the app; a fresh one by default. Set its answers before opening. */
  fake?: FakeDevnet;
  rpc?: MockRpcOptions;
  /** Remember devnet before the page loads, as a returning visitor has. Default true. When false, a first visit: nothing is remembered. */
  selectDevnet?: boolean;
  /** The network a returning visitor remembers; overrides `selectDevnet`. */
  remember?: "devnet" | "simulation" | null;
  /** Make the endpoint refuse every request, as an unreachable one does, from the start. */
  unreachable?: boolean;
  /** Creating the gateway waits for this promise, as a slow chunk load does. */
  slowGateway?: Promise<void>;
  /** Runs after the endpoint is mocked and before the app is mounted. */
  beforeMount?: (rpc: MockRpc) => void;
}

/** Mounts the app at `path` on devnet. */
export async function openDevnet(path: string, o: OpenOptions = {}): Promise<OpenedDevnet> {
  const fake = o.fake ?? createFakeDevnet();
  window.localStorage.clear();
  const remembered =
    o.remember !== undefined ? o.remember : o.selectDevnet === false ? null : "devnet";
  if (remembered) window.localStorage.setItem(NETWORK_KEY, remembered);
  createFakeIdb().install();
  const rpc = installMockRpc({
    genesis: DEVNET_GENESIS,
    defaultBalance: ENOUGH,
    ...(o.rpc ?? {}),
  });
  current = { rpc };
  if (o.unreachable) rpc.unreachable = true;
  o.beforeMount?.(rpc);
  let created = 0;
  vi.doMock("../../src/chain/devnet/devnet-gateway.ts", () => ({
    createDevnetGateway: () => {
      created += 1;
      return o.slowGateway ? o.slowGateway.then(() => fake) : fake;
    },
  }));
  const app = await mountApp(path);
  return { fake, rpc, app, created: () => created };
}

/** Undoes `openDevnet`; call it from `afterEach`. */
export function teardownDevnet(): void {
  cleanup();
  current.rpc?.restore();
  current = { rpc: null };
  vi.doUnmock("../../src/chain/devnet/devnet-gateway.ts");
  window.localStorage.clear();
}

/** Makes `address` the account the app acts for, as a connected wallet would. */
export async function actAs(address: Address, kind: Signer["kind"] = "wallet"): Promise<void> {
  const signer = await import("../../src/features/wallet/signer.ts");
  await act(async () => {
    signer.setActiveSigner({
      address,
      kind,
      label: "Test account",
      network: "devnet",
      transactionSigner: { address } as never,
    });
  });
}

/** Waits until the app has confirmed the endpoint as devnet's. */
export async function endpointConfirmed(): Promise<void> {
  const endpoint = await import("../../src/features/devnet/endpoint.ts");
  await until(() => expect(endpoint.getDevnetEndpoint().status).toBe("devnet"));
}

/** Clicks a button by its accessible name. */
export async function press(name: string | RegExp): Promise<void> {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
}

/** Pastes `text` onto the board's grid, as a solver or a creator does. */
export async function pasteBoard(text: string): Promise<void> {
  await until(() => expect(screen.getByRole("grid")).toBeTruthy(), 15_000);
  await act(async () => {
    fireEvent.paste(screen.getByRole("grid"), { clipboardData: { getData: () => text } });
  });
}

export const body = (): string => document.body.textContent ?? "";
