// `getAccounts` through the SDK's retrying transport (spec 7.2 "Failed reads", "Old answers"): at
// most 100 addresses to a request, the order kept, null for an absent account, `contextSlot` the
// smallest of the parts, a failed part repeated alone, and no request for no addresses.

import { type Address, generateKeyPairSigner } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { withRetries } from "../../src/retry.ts";
import {
  type AccountSnapshot,
  type Read,
  type ReadOptions,
  type Scheduler,
  type Transport,
  TransportReadError,
} from "../../src/transport.ts";

const OWNER = "11111111111111111111111111111111" as Address;

async function addressesOf(count: number): Promise<Address[]> {
  const keys = await Promise.all(Array.from({ length: count }, () => generateKeyPairSigner()));
  return keys.map((k) => k.address);
}

/** An account whose data carries its own position in the full list; absent when `index % 3 === 2`. */
const snapshotOf = (address: Address, index: number): AccountSnapshot | null =>
  index % 3 === 2
    ? null
    : {
        address,
        owner: OWNER,
        lamports: BigInt(index) + 1n,
        data: Uint8Array.of(index & 0xff, index >> 8),
        executable: false,
      };

interface Fake {
  readonly transport: Transport;
  /** The addresses of every request, failed ones included. */
  readonly requests: Address[][];
  readonly asked: ReadOptions[];
  readonly pauses: number[];
  readonly scheduler: Scheduler;
}

/**
 * A node that answers from `all`, with `slotOf(partIndex)` for the part that starts at
 * `partIndex * 100`, and fails a request when `fail(requestNumber, firstIndex)` says so.
 */
function fakeNode(
  all: readonly Address[],
  slotOf: (firstIndex: number) => bigint,
  fail: (requestNumber: number, firstIndex: number) => boolean = () => false,
): Fake {
  const requests: Address[][] = [];
  const asked: ReadOptions[] = [];
  const pauses: number[] = [];
  const scheduler: Scheduler = {
    async sleep(ms) {
      pauses.push(ms);
    },
  };
  const transport = {
    async getAccounts(
      addresses: readonly Address[],
      options: ReadOptions,
    ): Promise<Read<(AccountSnapshot | null)[]>> {
      const number = requests.length;
      requests.push([...addresses]);
      asked.push(options);
      const first = all.indexOf(addresses[0] as Address);
      if (fail(number, first)) throw new TransportReadError("unavailable", "the node is busy");
      return {
        value: addresses.map((a, i) => snapshotOf(a, first + i)),
        contextSlot: slotOf(first),
      };
    },
  } as unknown as Transport;
  return { transport, requests, asked, pauses, scheduler };
}

const retrying = (node: Fake) =>
  withRetries(node.transport, { scheduler: node.scheduler, timeoutMs: 120_000 });

describe("getAccounts through the retrying transport splits over 100 addresses", () => {
  it("0 addresses: no request, an empty answer that is as new as the slot asked for", async () => {
    const node = fakeNode([], () => 5n);
    const transport = retrying(node);
    expect(await transport.getAccounts([], { commitment: "confirmed" })).toEqual({
      value: [],
      contextSlot: 0n,
    });
    expect(
      await transport.getAccounts([], { commitment: "confirmed", minContextSlot: 42n }),
    ).toEqual({ value: [], contextSlot: 42n });
    expect(node.requests).toHaveLength(0);
  });

  for (const [count, parts] of [
    [1, [1]],
    [100, [100]],
    [101, [100, 1]],
    [200, [100, 100]],
    [250, [100, 100, 50]],
  ] as const) {
    it(`${count} addresses: requests of ${parts.join(", ")}, in order, null for the absent, the smallest slot`, async () => {
      const all = await addressesOf(count);
      // The parts answer at slots 30, 20, 25: the answer is as old as the oldest.
      const slots = [30n, 20n, 25n];
      const node = fakeNode(all, (first) => slots[first / 100] as bigint);
      const answer = await retrying(node).getAccounts(all, { commitment: "confirmed" });
      expect(node.requests.map((r) => r.length)).toEqual(parts);
      expect(node.requests.every((r) => r.length <= 100)).toBe(true);
      expect(node.requests.flat()).toEqual(all);
      expect(answer.value).toHaveLength(count);
      for (const [i, address] of all.entries()) {
        const snapshot = answer.value[i];
        if (i % 3 === 2) {
          expect(snapshot, `account ${i} is absent`).toBeNull();
        } else {
          expect(snapshot?.address).toBe(address);
          expect(snapshot?.lamports).toBe(BigInt(i) + 1n);
        }
      }
      const oldest = slots.slice(0, parts.length).sort((a, b) => (a < b ? -1 : 1))[0];
      expect(answer.contextSlot).toBe(oldest);
      expect(node.pauses, "nothing failed, nothing waited").toHaveLength(0);
    });
  }

  it("every part is asked for the same slot and commitment as the call", async () => {
    const all = await addressesOf(250);
    const node = fakeNode(all, () => 90n);
    await retrying(node).getAccounts(all, { commitment: "finalized", minContextSlot: 77n });
    expect(node.asked.map((o) => [o.commitment, o.minContextSlot])).toEqual([
      ["finalized", 77n],
      ["finalized", 77n],
      ["finalized", 77n],
    ]);
  });

  it("a part that fails is repeated alone: the other parts are asked once, and the answer is whole", async () => {
    const all = await addressesOf(250);
    // The second part (it starts at 100) fails on its first two requests.
    let failures = 0;
    const node = fakeNode(
      all,
      () => 50n,
      (_number, first) => first === 100 && failures++ < 2,
    );
    const answer = await retrying(node).getAccounts(all, { commitment: "confirmed" });
    expect(node.requests.map((r) => [all.indexOf(r[0] as Address), r.length])).toEqual([
      [0, 100],
      [100, 100],
      [100, 100],
      [100, 100],
      [200, 50],
    ]);
    expect(node.pauses).toHaveLength(2);
    expect(answer.value).toHaveLength(250);
    expect(answer.value.map((v) => v?.address ?? null)).toEqual(
      all.map((a, i) => (i % 3 === 2 ? null : a)),
    );
  });

  it("a part that answers older than the slot asked for is repeated alone, too", async () => {
    const all = await addressesOf(150);
    let answers = 0;
    // The first part answers at slot 10, then 12; the second at 20. The call asks for 11 or later.
    const node = fakeNode(all, (first) => (first === 0 ? (answers++ === 0 ? 10n : 12n) : 20n));
    const answer = await retrying(node).getAccounts(all, {
      commitment: "confirmed",
      minContextSlot: 11n,
    });
    expect(node.requests.map((r) => [all.indexOf(r[0] as Address), r.length])).toEqual([
      [0, 100],
      [0, 100],
      [100, 50],
    ]);
    expect(answer.contextSlot).toBe(12n);
  });
});
