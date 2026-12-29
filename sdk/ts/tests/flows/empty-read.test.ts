// Spec 7.2 "Old answers", last sentence: a read of no accounts sends no request, and its empty
// answer is never old. The listing of a solver with no Submission reads no accounts after the
// program-accounts read. The real RPC transport answers that empty read with `contextSlot: 0n`
// (see `getAccounts` in src/rpc.ts), which LiteSVM and the FakeWorld do not, so these tests drive
// `createRpcTransport` over a stubbed JSON-RPC transport, and a transport of the caller's own.

import { createSolanaRpcFromTransport } from "@solana/kit";
import { describe, expect, it } from "vitest";
import {
  type AccountSnapshot,
  createRpcTransport,
  createSudokuBountyClient,
  type Read,
  type Scheduler,
  type Transport,
} from "../../src/index.ts";
import { newKey } from "../support/fake/wallets.ts";

const SLOT = 4_321;

/** A scheduler that spends no real time and counts the virtual time it was asked to wait. */
function countingScheduler() {
  const spent = { ms: 0, sleeps: 0 };
  const scheduler: Scheduler = {
    sleep: async (ms) => {
      spent.ms += ms;
      spent.sleeps += 1;
    },
    timeout: () => new Promise<void>(() => {}),
  };
  return { scheduler, spent };
}

/** A node that has no program account at all: every request is logged, the slot is real. */
function emptyNode() {
  const methods: { method: string; params: unknown }[] = [];
  const transport = (async ({ payload }: { payload: unknown }) => {
    const request = payload as { id: unknown; method: string; params: unknown };
    methods.push({ method: request.method, params: request.params });
    let result: unknown;
    if (request.method === "getProgramAccounts") {
      result = { context: { slot: SLOT }, value: [] };
    } else if (request.method === "getMultipleAccounts") {
      const [addresses] = request.params as [unknown[]];
      result = { context: { slot: SLOT }, value: addresses.map(() => null) };
    } else {
      throw new Error(`unexpected request ${request.method}`);
    }
    return { jsonrpc: "2.0", id: request.id, result };
  }) as unknown as Parameters<typeof createSolanaRpcFromTransport>[0];
  return { transport, methods };
}

describe("a solver with no Submission", () => {
  it("is an empty list at once over the real RPC transport, and no empty getMultipleAccounts is sent", async () => {
    const node = emptyNode();
    const { scheduler, spent } = countingScheduler();
    const rpc = createSolanaRpcFromTransport(node.transport);
    const client = await createSudokuBountyClient({
      transport: createRpcTransport(rpc as never),
      scheduler,
    });
    const solver = (await newKey()).address;

    await expect(client.sudokuBounty.listBounties({ solver })).resolves.toEqual([]);

    expect(spent).toEqual({ ms: 0, sleeps: 0 });
    expect(node.methods.map((m) => m.method)).toEqual(["getProgramAccounts"]);
    expect(node.methods.some((m) => m.method === "getMultipleAccounts")).toBe(false);
  });

  it("is an empty list at once on a transport of the caller's own that answers an empty read with slot 0", async () => {
    const { scheduler, spent } = countingScheduler();
    const asked: { method: string; count: number }[] = [];
    const transport: Transport = {
      async getClock() {
        throw new Error("the clock is not needed for an empty listing");
      },
      async getAccount() {
        throw new Error("no single read is needed");
      },
      async getAccounts(
        addresses: readonly unknown[],
      ): Promise<Read<readonly (AccountSnapshot | null)[]>> {
        asked.push({ method: "getAccounts", count: addresses.length });
        return { value: addresses.map(() => null), contextSlot: addresses.length === 0 ? 0n : 99n };
      },
      async getProgramAccounts() {
        asked.push({ method: "getProgramAccounts", count: 0 });
        return { value: [], contextSlot: BigInt(SLOT) };
      },
    } as unknown as Transport;
    const client = await createSudokuBountyClient({ transport, scheduler });
    const solver = (await newKey()).address;

    await expect(client.sudokuBounty.listBounties({ solver })).resolves.toEqual([]);

    expect(spent).toEqual({ ms: 0, sleeps: 0 });
    // The SDK answers an empty read itself, so the transport never sees an empty list.
    expect(asked.filter((a) => a.method === "getAccounts" && a.count === 0)).toEqual([]);
  });
});
