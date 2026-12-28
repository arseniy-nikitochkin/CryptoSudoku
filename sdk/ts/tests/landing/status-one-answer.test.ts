/**
 * Spec 7.2 "Status computed for the caller" and "Old answers": `getStatus`
 * reads the clock, the Bounty and the caller's Submission from one answer of one
 * `getAccounts` request, so that they describe one moment, and reports the slot
 * of that answer. A minimum slot asked for is passed on, and an older answer
 * counts as a failed read.
 */

import type { Address } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { InvalidAccountError, NetworkError } from "../../src/index.ts";
import {
  buildSubmission,
  commitmentOf,
  PROGRAM,
  rejection,
  SOLUTION_A,
} from "../support/fake/fixtures.ts";
import { clientFor, type Scenario, scenario } from "../support/fake/scenario.ts";

const CLOCK = "SysvarC1ock11111111111111111111111111111111" as Address;

const callsOf = (s: Scenario, method: string) => s.world.calls.filter((c) => c.method === method);

async function submit(s: Scenario, seq = 2) {
  const built = await buildSubmission({
    bounty: s.bounty.address,
    solver: s.solver.address,
    commitment: await commitmentOf(s.bounty.address, s.solver.address, SOLUTION_A),
    seq,
    bountyCreatedSlot: s.createdSlot,
  });
  s.world.setAccount(built.address, built.snapshot);
  return built.address;
}

describe("one answer", () => {
  it("one getAccounts request for the clock, the Bounty and the Submission, and no other read", async () => {
    const s = await scenario();
    const address = await submit(s);
    s.world.accountReads.length = 0;
    s.world.calls.length = 0;
    const status = await clientFor(s).sudokuBounty.getStatus(s.bounty.address);
    expect(s.world.calls.map((c) => c.method)).toEqual(["getAccounts"]);
    expect(s.world.accountReads).toHaveLength(1);
    expect(s.world.accountReads[0]?.addresses).toEqual([CLOCK, s.bounty.address, address]);
    expect(s.world.accountReads[0]?.commitment).toBe("confirmed");
    expect(status.solver?.submission?.seq).toBe(2);
    expect(status.bounty).toBe(s.bounty.address);
  });

  it("without a caller the Submission is not asked for", async () => {
    const s = await scenario();
    const reader = (await import("../support/fake/fixtures.ts")).makeClient({
      world: s.world,
      wallet: null,
    } as never);
    s.world.accountReads.length = 0;
    s.world.calls.length = 0;
    const status = await reader.sudokuBounty.getStatus(s.bounty.address);
    expect(s.world.accountReads).toHaveLength(1);
    expect(s.world.accountReads[0]?.addresses).toEqual([CLOCK, s.bounty.address]);
    expect(status.solver).toBeUndefined();
  });

  it("a solver named in the options is the one asked for, not the identity", async () => {
    const s = await scenario();
    const other = (await import("../support/fake/wallets.ts")).newKey;
    const key = await other();
    s.world.accountReads.length = 0;
    await clientFor(s).sudokuBounty.getStatus(s.bounty.address, { solver: key.address });
    const asked = s.world.accountReads[0]?.addresses ?? [];
    expect(asked).toHaveLength(3);
    expect(asked[2]).not.toBe(s.solver.address);
    expect(asked).not.toContain(s.solver.address);
  });

  it("carries the slot of that answer, and the clock and the Bounty in it are of that moment", async () => {
    const s = await scenario();
    await submit(s);
    s.world.accountReads.length = 0;
    const status = await clientFor(s).sudokuBounty.getStatus(s.bounty.address);
    expect(status.contextSlot).toBe(s.world.accountReads[0]?.contextSlot);
    expect(typeof status.contextSlot).toBe("bigint");
    expect(status.clock.slot).toBe(status.contextSlot);
  });

  it("a Submission that is absent is no error: the status holds no Submission", async () => {
    const s = await scenario();
    const status = await clientFor(s).sudokuBounty.getStatus(s.bounty.address);
    expect(status.solver?.submission ?? null).toBeNull();
  });
});

describe("a minimum slot", () => {
  it("is passed to the one request", async () => {
    const s = await scenario();
    s.world.accountReads.length = 0;
    const floor = s.world.slotAt("confirmed");
    await clientFor(s).sudokuBounty.getStatus(s.bounty.address, { minContextSlot: floor });
    expect(s.world.accountReads[0]?.minContextSlot).toBe(floor);
  });

  it("an answer below it is a failed read, repeated until the node reaches it", async () => {
    const s = await scenario();
    const floor = s.world.slotAt("confirmed") + 6n;
    const status = await clientFor(s).sudokuBounty.getStatus(s.bounty.address, {
      minContextSlot: floor,
    });
    expect(status.contextSlot).toBeGreaterThanOrEqual(floor);
    expect(callsOf(s, "getAccounts").length).toBeGreaterThan(1);
  });

  it("a node that ignores the minimum and answers older is never believed", async () => {
    const s = await scenario();
    s.world.honorMinContextSlot = false;
    const floor = s.world.slotAt("confirmed") + 1_000_000n;
    const error = await rejection(
      clientFor(s, { readRetries: 3 }).sudokuBounty.getStatus(s.bounty.address, {
        minContextSlot: floor,
      }),
    );
    expect(error).toBeInstanceOf(NetworkError);
  });
});

describe("errors from the one answer", () => {
  it("an absent Bounty: InvalidAccountError, not-found, naming the Bounty", async () => {
    const s = await scenario();
    s.world.setAccount(s.bounty.address, null);
    const error = await rejection(clientFor(s).sudokuBounty.getStatus(s.bounty.address));
    expect(error).toBeInstanceOf(InvalidAccountError);
    expect(error).toMatchObject({ reason: "not-found", address: s.bounty.address });
  });

  it("a Bounty of the wrong size", async () => {
    const s = await scenario();
    s.world.setAccount(s.bounty.address, {
      address: s.bounty.address,
      owner: PROGRAM,
      lamports: 1_000_000n,
      data: new Uint8Array(100),
      executable: false,
    });
    const error = await rejection(clientFor(s).sudokuBounty.getStatus(s.bounty.address));
    expect(error).toBeInstanceOf(InvalidAccountError);
    expect(error).toMatchObject({ address: s.bounty.address });
  });

  it("a Bounty of another owner", async () => {
    const s = await scenario();
    const read = await s.world.getAccount(s.bounty.address, { commitment: "confirmed" });
    s.world.setAccount(s.bounty.address, {
      ...(read.value as NonNullable<typeof read.value>),
      owner: CLOCK,
    });
    const error = await rejection(clientFor(s).sudokuBounty.getStatus(s.bounty.address));
    expect(error).toBeInstanceOf(InvalidAccountError);
    expect(error).toMatchObject({ address: s.bounty.address });
  });

  it("a Bounty whose discriminator is wrong", async () => {
    const s = await scenario();
    const read = await s.world.getAccount(s.bounty.address, { commitment: "confirmed" });
    const account = read.value as NonNullable<typeof read.value>;
    const data = Uint8Array.from(account.data);
    data[0] = (data[0] ?? 0) ^ 0xff;
    s.world.setAccount(s.bounty.address, { ...account, data });
    const error = await rejection(clientFor(s).sudokuBounty.getStatus(s.bounty.address));
    expect(error).toBeInstanceOf(InvalidAccountError);
    expect((error as InvalidAccountError).address).toBe(s.bounty.address);
  });

  it("a malformed Submission: wrong size, wrong discriminator, naming the Submission", async () => {
    const s = await scenario();
    const built = await buildSubmission({
      bounty: s.bounty.address,
      solver: s.solver.address,
      commitment: new Uint8Array(32),
    });
    s.world.setAccount(built.address, { ...built.snapshot, data: new Uint8Array(40) });
    const size = await rejection(clientFor(s).sudokuBounty.getStatus(s.bounty.address));
    expect(size).toBeInstanceOf(InvalidAccountError);
    expect(size).toMatchObject({ address: built.address });

    const data = Uint8Array.from(built.snapshot.data);
    data[0] = (data[0] ?? 0) ^ 0xff;
    s.world.setAccount(built.address, { ...built.snapshot, data });
    const kind = await rejection(clientFor(s).sudokuBounty.getStatus(s.bounty.address));
    expect(kind).toBeInstanceOf(InvalidAccountError);
    expect(kind).toMatchObject({ address: built.address });
  });

  it("a malformed Submission does not stop a read that does not ask for one", async () => {
    const s = await scenario();
    const built = await buildSubmission({
      bounty: s.bounty.address,
      solver: s.solver.address,
      commitment: new Uint8Array(32),
    });
    s.world.setAccount(built.address, { ...built.snapshot, data: new Uint8Array(40) });
    const reader = (await import("../support/fake/fixtures.ts")).makeClient({
      world: s.world,
      wallet: null,
    } as never);
    const status = await reader.sudokuBounty.getStatus(s.bounty.address);
    expect(status.bounty).toBe(s.bounty.address);
  });
});
