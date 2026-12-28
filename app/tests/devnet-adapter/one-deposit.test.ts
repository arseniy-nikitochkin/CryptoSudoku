/**
 * Spec 8 "Devnet", "One deposit per create", and 7.2 "How a call ends": the
 * app chooses the `id` of a create and records it with the creator and the
 * bounty's address before the wallet is asked to sign. The record goes only
 * when the person is told that a Bounty is there: the create succeeded, or a later
 * create found it and says so; a read, a listing or a poll does not remove it. While a record is left, every
 * create of that creator uses its `id`, so at most one of them can hold a
 * deposit. Before a create with a recorded `id`, the app looks at the address:
 * a Bounty there means nothing is sent and the record goes (the person is told); an address that
 * cannot be read means nothing is sent. A create started while another runs for
 * the same creator, in any tab, is refused, never queued. The money is checked
 * on the chain: how many Bounty accounts exist, and what the creator paid.
 */

import type { Address } from "@solana/kit";
import { TransportReadError } from "@sudoku-bounty/sdk";
import { describe, expect, it, vi } from "vitest";
import { board } from "../../../sdk/ts/tests/support/svm/boards.ts";
import { ChainError } from "../../src/chain/errors.ts";
import type { CreateRecorded } from "../../src/chain/gateway.ts";
import {
  type Actor,
  type AdapterWorld,
  abortAfterSend,
  adapterWorld,
  BOUNTY_SIZE,
  CREATE_RECORD_PREFIX,
  createInput,
  rejection,
  setupAdapterEnv,
  TestStorage,
  trace,
} from "../helpers/adapter/world.ts";

setupAdapterEnv();

const PRIZE = 1_000_000n;
const WINNERS = 2;
const DEPOSIT = PRIZE * BigInt(WINNERS);

const detail = (error: unknown) => {
  expect(error).toBeInstanceOf(ChainError);
  return (error as ChainError).detail;
};

const recordKey = (who: Actor) => CREATE_RECORD_PREFIX + who.address;
const record = (w: AdapterWorld, who: Actor) => w.storage.getItem(recordKey(who));

/** A create that is signed and sent and then ends with its outcome unknown, the transaction never reaching the chain. */
async function unknownNotLanded(w: AdapterWorld, who: Actor, gateway = w.gateway()) {
  w.net.dropSendsWhen(() => true);
  const recorded: CreateRecorded[] = [];
  const error = await abortAfterSend(gateway, (signal) =>
    gateway.createBounty(createInput(), {
      signer: who.signer,
      signal,
      onRecorded: (r) => void recorded.push(r),
    }),
  );
  w.net.dropSendsWhen(null);
  const d = detail(error);
  if (d.kind !== "outcome-unknown") throw new Error(`expected an unknown outcome, got ${d.kind}`);
  expect(w.bountiesOnChain()).toEqual([]);
  const [signature] = d.signatures;
  if (!signature || d.bounty === null)
    throw new Error("an unknown create carries its signature and bounty");
  return {
    gateway,
    recorded: recorded[0] as CreateRecorded,
    bounty: d.bounty,
    signature,
    detail: d,
  };
}

/** A create that is signed and sent and lands, but whose call ends before it knows. */
async function unknownLanded(w: AdapterWorld, who: Actor, gateway = w.gateway()) {
  const recorded: CreateRecorded[] = [];
  const error = await abortAfterSend(gateway, (signal) =>
    gateway.createBounty(createInput(), {
      signer: who.signer,
      signal,
      onRecorded: (r) => void recorded.push(r),
    }),
  );
  const d = detail(error);
  if (d.kind !== "outcome-unknown") throw new Error(`expected an unknown outcome, got ${d.kind}`);
  return { gateway, recorded: recorded[0] as CreateRecorded, bounty: d.bounty as Address };
}

/**
 * The first create reaches the chain late: the same creator, the same `id` and the same
 * arguments, as a transaction of its own that LiteSVM runs now, with the blockhash that is
 * current (the one the transaction being sent uses). The withheld bytes themselves cannot be
 * delivered: LiteSVM accepts only its latest blockhash.
 */
async function landsLate(w: AdapterWorld, who: Actor, id: bigint): Promise<void> {
  const client = w.base.client(who.key, { selfPay: true });
  const built = await client.sudokuBounty.instructions.createBounty({
    board: board(2),
    prize: { asset: "SOL", perWinner: PRIZE },
    winners: WINNERS,
    schedule: { commitFor: 600, revealFor: 7_200 },
    id,
  });
  w.base.state.keepBlockhash = true;
  try {
    const result = await w.base.sendRaw(who.key, built.instructions);
    if (!result.ok) throw new Error(`the late create failed: ${result.error}`);
  } finally {
    w.base.state.keepBlockhash = false;
  }
}

/** What the creator paid beyond the one deposit: fees only. */
function paidBeyondDeposit(w: AdapterWorld, who: Actor, before: bigint, rent: bigint): bigint {
  return before - (w.svm.getBalance(who.address) ?? 0n) - rent - DEPOSIT;
}

describe("the id is recorded before the wallet is asked, and goes only when a Bounty is there", () => {
  it("writes the record before the wallet signs, and removes it once the create landed", async () => {
    const w = await adapterWorld();
    const gw = w.gateway();
    const creator = await w.actor("creator");
    const seen: { stored: string | null; asked: number; sent: number }[] = [];
    const created = await gw.createBounty(createInput(), {
      signer: creator.signer,
      onRecorded: (r) => {
        seen.push({
          stored: record(w, creator),
          asked: creator.asked(),
          sent: w.net.count("sendTransaction"),
        });
        expect(r.storage).toBe("local-storage");
      },
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.asked).toBe(0);
    expect(seen[0]?.sent).toBe(0);
    expect(JSON.parse(seen[0]?.stored ?? "null")).toEqual({
      id: created.id.toString(),
      bounty: created.bounty,
    });
    // A Bounty is there: no record.
    expect(record(w, creator)).toBeNull();
  });

  it("keeps the record after an unknown outcome, and a listing that shows nothing does not remove it", async () => {
    const w = await adapterWorld();
    const creator = await w.actor("creator");
    const first = await unknownNotLanded(w, creator);
    expect(record(w, creator)).not.toBeNull();
    expect(JSON.parse(record(w, creator) ?? "{}")).toEqual({
      id: first.recorded.id.toString(),
      bounty: first.bounty,
    });
    await first.gateway.listBounties();
    await first.gateway.getBounty(first.bounty);
    expect(record(w, creator)).not.toBeNull();
  });

  it("a listing, a page or a poll that shows the Bounty does not remove the record; the next create says it is there and sends nothing, and only the one after makes a new bounty", async () => {
    for (const how of ["listing", "page", "other tab", "poll"] as const) {
      const w = await adapterWorld();
      const creator = await w.actor("creator");
      const first = await unknownNotLanded(w, creator);
      await landsLate(w, creator, first.recorded.id);
      expect(w.bountiesOnChain()).toEqual([first.bounty]);
      const rentAndDeposit = w.base.lamportsOf(first.bounty);
      if (how === "listing") expect(await first.gateway.listBounties()).toHaveLength(1);
      else if (how === "page") expect(await first.gateway.getBounty(first.bounty)).not.toBeNull();
      else if (how === "other tab") {
        const tab = w.gateway();
        expect(await tab.listBounties()).toHaveLength(1);
        expect(await tab.getBounty(first.bounty)).not.toBeNull();
      } else {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
        try {
          const off = first.gateway.subscribeChanges(() => {});
          await vi.advanceTimersByTimeAsync(21_000);
          off();
        } finally {
          vi.useRealTimers();
        }
      }
      // The person has not been told: the record is still there.
      expect(record(w, creator), how).not.toBeNull();
      const sent = w.net.count("sendTransaction");
      const asked = creator.asked();
      const lamports = w.svm.getBalance(creator.address);

      // Pressing Create again sends nothing and names the Bounty.
      const again = await rejection(
        first.gateway.createBounty(createInput(), { signer: creator.signer }),
      );
      expect(detail(again), how).toMatchObject({ kind: "bounty-exists", bounty: first.bounty });
      expect(w.net.count("sendTransaction")).toBe(sent);
      expect(creator.asked()).toBe(asked);
      expect(w.svm.getBalance(creator.address)).toBe(lamports);
      expect(w.bountiesOnChain()).toEqual([first.bounty]);
      expect(w.base.lamportsOf(first.bounty)).toBe(rentAndDeposit);
      // Now the person has been told: the record is gone, and the press after that is a new bounty.
      expect(record(w, creator), how).toBeNull();
      const next = await first.gateway.createBounty(createInput(), { signer: creator.signer });
      expect(next.bounty).not.toBe(first.bounty);
      expect(w.bountiesOnChain().sort()).toEqual([first.bounty, next.bounty].sort());
    }
  });
});

describe("a second create after an unknown outcome cannot make a second deposit", () => {
  it("never landed: the next create uses the recorded id and the chain holds one Bounty", async () => {
    for (const reload of [false, true]) {
      const w = await adapterWorld();
      const creator = await w.actor("creator");
      const before = w.svm.getBalance(creator.address) ?? 0n;
      const first = await unknownNotLanded(w, creator);
      const gateway = reload ? w.gateway() : first.gateway;
      const recorded: CreateRecorded[] = [];
      const second = await gateway.createBounty(createInput(), {
        signer: creator.signer,
        onRecorded: (r) => void recorded.push(r),
      });
      expect(second.bounty).toBe(first.bounty);
      expect(second.id).toBe(first.recorded.id);
      expect(recorded[0]?.id).toBe(first.recorded.id);
      expect(w.bountiesOnChain()).toEqual([first.bounty]);
      expect(w.base.lamportsOf(first.bounty)).toBe(w.base.rent(BOUNTY_SIZE) + DEPOSIT);
      expect(paidBeyondDeposit(w, creator, before, w.base.rent(BOUNTY_SIZE))).toBeLessThan(20_000n);
      expect(record(w, creator)).toBeNull();
    }
  });

  it("landed: the next create sends nothing, says the earlier one landed and names the Bounty", async () => {
    for (const reload of [false, true]) {
      const w = await adapterWorld();
      const creator = await w.actor("creator");
      const first = await unknownLanded(w, creator);
      expect(w.bountiesOnChain()).toEqual([first.bounty]);
      const lamports = w.svm.getBalance(creator.address);
      const sent = w.net.count("sendTransaction");
      const asked = creator.asked();
      const gateway = reload ? w.gateway() : first.gateway;
      const t = trace(gateway);
      const error = await rejection(
        gateway.createBounty(createInput(), { signer: creator.signer }),
      );
      expect(detail(error)).toEqual({
        kind: "bounty-exists",
        bounty: first.bounty,
        signature: null,
        landed: false,
      });
      expect(w.net.count("sendTransaction")).toBe(sent);
      expect(creator.asked()).toBe(asked);
      expect(w.svm.getBalance(creator.address)).toBe(lamports);
      expect(w.bountiesOnChain()).toEqual([first.bounty]);
      // The earlier create's Bounty is known: the record goes.
      expect(record(w, creator)).toBeNull();
      // The operation says it failed, never that something was sent.
      expect(t.events.filter((e) => e.type === "tx.signed" || e.type === "tx.sent")).toEqual([]);
    }
  });

  it("after the record went, a later create is a new bounty and may hold its own deposit", async () => {
    const w = await adapterWorld();
    const creator = await w.actor("creator");
    const first = await unknownLanded(w, creator);
    const gw = first.gateway;
    await rejection(gw.createBounty(createInput(), { signer: creator.signer }));
    const next = await gw.createBounty(createInput(), { signer: creator.signer });
    expect(next.bounty).not.toBe(first.bounty);
    expect(w.bountiesOnChain().sort()).toEqual([first.bounty, next.bounty].sort());
  });

  it("is per creator: another creator's create is not tied to the record", async () => {
    const w = await adapterWorld();
    const [x, y] = await Promise.all([w.actor("x"), w.actor("y")]);
    const first = await unknownNotLanded(w, x);
    const other = await first.gateway.createBounty(createInput(), { signer: y.signer });
    expect(other.bounty).not.toBe(first.bounty);
    expect(record(w, x)).not.toBeNull();
    expect(record(w, y)).toBeNull();
  });
});

describe("a create in between leaves the record", () => {
  it("cancelled in the wallet: the record stays and the next create reuses the id", async () => {
    const w = await adapterWorld();
    const creator = await w.actor("creator");
    const first = await unknownNotLanded(w, creator);
    creator.refuse(true);
    const error = await rejection(
      first.gateway.createBounty(createInput(), { signer: creator.signer }),
    );
    expect(detail(error).kind).toBe("wallet-rejected");
    expect(w.bountiesOnChain()).toEqual([]);
    expect(record(w, creator)).not.toBeNull();
    creator.refuse(false);
    const third = await first.gateway.createBounty(createInput(), { signer: creator.signer });
    expect(third.bounty).toBe(first.bounty);
    expect(w.bountiesOnChain()).toEqual([first.bounty]);
  });

  it("cancelled in the wallet, then the first lands late: the next create sends nothing", async () => {
    const w = await adapterWorld();
    const creator = await w.actor("creator");
    const first = await unknownNotLanded(w, creator);
    creator.refuse(true);
    await rejection(first.gateway.createBounty(createInput(), { signer: creator.signer }));
    creator.refuse(false);
    await landsLate(w, creator, first.recorded.id);
    const sent = w.net.count("sendTransaction");
    const asked = creator.asked();
    const error = await rejection(
      first.gateway.createBounty(createInput(), { signer: creator.signer }),
    );
    expect(detail(error)).toMatchObject({ kind: "bounty-exists", bounty: first.bounty });
    expect(w.net.count("sendTransaction")).toBe(sent);
    expect(creator.asked()).toBe(asked);
    expect(w.bountiesOnChain()).toEqual([first.bounty]);
  });

  it("refused in onRecorded: nothing is signed or sent, the record stays and the next create reuses the id", async () => {
    const w = await adapterWorld();
    const creator = await w.actor("creator");
    const first = await unknownNotLanded(w, creator);
    const sent = w.net.count("sendTransaction");
    const asked = creator.asked();
    const error = await rejection(
      first.gateway.createBounty(createInput(), {
        signer: creator.signer,
        onRecorded: async () => {
          throw new Error("the screen refused");
        },
      }),
    );
    expect(detail(error)).toEqual({ kind: "cancelled" });
    expect(creator.asked()).toBe(asked);
    expect(w.net.count("sendTransaction")).toBe(sent);
    expect(record(w, creator)).not.toBeNull();
    const third = await first.gateway.createBounty(createInput(), { signer: creator.signer });
    expect(third.bounty).toBe(first.bounty);
    expect(w.bountiesOnChain()).toEqual([first.bounty]);
  });

  it("failed before it was sent: the record stays and the next create reuses the id", async () => {
    const w = await adapterWorld();
    const creator = await w.actor("creator");
    const first = await unknownNotLanded(w, creator);
    const asked = creator.asked();
    const error = await rejection(
      first.gateway.createBounty(createInput({ schedule: { commitFor: 10, revealFor: 7_200 } }), {
        signer: creator.signer,
      }),
    );
    expect(detail(error)).toMatchObject({ kind: "precheck", error: "InvalidSchedule" });
    expect(creator.asked()).toBe(asked);
    expect(record(w, creator)).not.toBeNull();
    const third = await first.gateway.createBounty(createInput(), { signer: creator.signer });
    expect(third.bounty).toBe(first.bounty);
    expect(w.bountiesOnChain()).toEqual([first.bounty]);
  });

  it("a first create that failed before it was sent also leaves its id for the next one", async () => {
    const w = await adapterWorld();
    const creator = await w.actor("creator");
    const gw = w.gateway();
    const recorded: CreateRecorded[] = [];
    await rejection(
      gw.createBounty(createInput({ winners: 0 }), {
        signer: creator.signer,
        onRecorded: (r) => void recorded.push(r),
      }),
    );
    expect(record(w, creator)).not.toBeNull();
    const next = await gw.createBounty(createInput(), {
      signer: creator.signer,
      onRecorded: (r) => void recorded.push(r),
    });
    expect(recorded.map((r) => r.id)).toEqual([recorded[0]?.id, recorded[0]?.id]);
    expect(next.id).toBe(recorded[0]?.id);
  });
});

describe("the first create lands between the look at the address and the send", () => {
  it("the second one fails with the Bounty existing, carrying its signature, and the chain holds one deposit", async () => {
    for (const reload of [false, true]) {
      const w = await adapterWorld();
      const creator = await w.actor("creator");
      const before = w.svm.getBalance(creator.address) ?? 0n;
      const first = await unknownNotLanded(w, creator);
      const gateway = reload ? w.gateway() : first.gateway;
      let lookedAt = -1;
      w.net.beforeSend(async () => {
        lookedAt = w.net.count("getAccounts");
        w.net.beforeSend(null);
        // The slow first create reaches the chain now, before the second one is forwarded.
        await landsLate(w, creator, first.recorded.id);
      });
      const error = await rejection(
        gateway.createBounty(createInput(), { signer: creator.signer }),
      );
      const d = detail(error);
      expect(lookedAt).toBeGreaterThan(0);
      expect(d).toMatchObject({ kind: "bounty-exists", bounty: first.bounty, landed: true });
      expect((d as { signature: string | null }).signature).not.toBeNull();
      expect((d as { signature: string | null }).signature).not.toBe(first.signature);
      expect(w.bountiesOnChain()).toEqual([first.bounty]);
      expect(w.base.lamportsOf(first.bounty)).toBe(w.base.rent(BOUNTY_SIZE) + DEPOSIT);
      expect(paidBeyondDeposit(w, creator, before, w.base.rent(BOUNTY_SIZE))).toBeLessThan(30_000n);
      expect(record(w, creator)).toBeNull();
    }
  });
});

describe("an address that cannot be read sends nothing", () => {
  it("the record is kept, nothing is signed or sent, and a later create with a readable address reuses the id", async () => {
    const w = await adapterWorld();
    const creator = await w.actor("creator");
    const first = await unknownNotLanded(w, creator);
    const sent = w.net.count("sendTransaction");
    const asked = creator.asked();
    const heal = w.net.fail(["getAccounts", "getAccount", "getProgramAccounts"], () =>
      Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }),
    );
    const error = await rejection(
      first.gateway.createBounty(createInput(), { signer: creator.signer }),
    );
    expect(detail(error).kind).toBe("network");
    expect(w.net.count("sendTransaction")).toBe(sent);
    expect(creator.asked()).toBe(asked);
    expect(record(w, creator)).not.toBeNull();
    heal();
    const third = await first.gateway.createBounty(createInput(), { signer: creator.signer });
    expect(third.bounty).toBe(first.bounty);
    expect(w.bountiesOnChain()).toEqual([first.bounty]);
  });

  it("an unreadable address, though the Bounty is there, sends nothing either", async () => {
    const w = await adapterWorld();
    const creator = await w.actor("creator");
    const first = await unknownLanded(w, creator);
    const sent = w.net.count("sendTransaction");
    w.net.fail(["getAccounts", "getAccount"], () => new Error("503"));
    const error = await rejection(
      first.gateway.createBounty(createInput(), { signer: creator.signer }),
    );
    expect(detail(error).kind).toBe("network");
    expect(w.net.count("sendTransaction")).toBe(sent);
    expect(record(w, creator)).not.toBeNull();
  });
});

describe("the look at the address, apart from the create's own reads", () => {
  it("a look that fails once sends nothing, though every later read would work; the record stays and the next create uses the id", async () => {
    const w = await adapterWorld();
    const creator = await w.actor("creator");
    const first = await unknownNotLanded(w, creator);
    const sent = w.net.count("sendTransaction");
    const asked = creator.asked();
    // Only the first account read fails, and for good: a repeat cannot change it.
    w.net.fail(["getAccounts", "getAccount"], () => new TransportReadError("refused", "no"), 1);
    const error = await rejection(
      first.gateway.createBounty(createInput(), { signer: creator.signer }),
    );
    expect(detail(error).kind).toBe("network");
    expect(w.net.count("sendTransaction")).toBe(sent);
    expect(creator.asked()).toBe(asked);
    expect(w.bountiesOnChain()).toEqual([]);
    expect(record(w, creator)).not.toBeNull();
    const next = await first.gateway.createBounty(createInput(), { signer: creator.signer });
    expect(next.id).toBe(first.recorded.id);
    expect(w.bountiesOnChain()).toEqual([first.bounty]);
  });
});

describe("a create started while another runs is refused, never queued", () => {
  it("from the same gateway", async () => {
    const w = await adapterWorld();
    const creator = await w.actor("creator");
    const gw = w.gateway();
    const hold = w.net.hold(["getLatestBlockhash"]);
    const running = gw.createBounty(createInput(), { signer: creator.signer });
    await hold.reached;
    const sent = w.net.count("sendTransaction");
    const error = await rejection(gw.createBounty(createInput(), { signer: creator.signer }));
    expect(detail(error)).toEqual({ kind: "create-pending", creator: creator.address });
    // Not queued: it does not run when the first one ends.
    hold.release();
    const created = await running;
    expect(w.net.count("sendTransaction")).toBe(sent + 1);
    expect(w.bountiesOnChain()).toEqual([created.bounty]);
    // The refused call neither touched nor removed the first one's record before it landed.
    expect(record(w, creator)).toBeNull();
  });

  it("from another gateway over the same storage (another tab)", async () => {
    const w = await adapterWorld();
    const creator = await w.actor("creator");
    const gw = w.gateway();
    const tab = w.gateway();
    const hold = w.net.hold(["getLatestBlockhash"]);
    const running = gw.createBounty(createInput(), { signer: creator.signer });
    await hold.reached;
    const error = await rejection(tab.createBounty(createInput(), { signer: creator.signer }));
    expect(detail(error)).toEqual({ kind: "create-pending", creator: creator.address });
    hold.release();
    const created = await running;
    expect(w.bountiesOnChain()).toEqual([created.bounty]);
  });

  it("does not stop another creator, and a refused create is a failed operation that signed nothing", async () => {
    const w = await adapterWorld();
    const [x, y] = await Promise.all([w.actor("x"), w.actor("y")]);
    const gw = w.gateway();
    const t = trace(gw);
    const hold = w.net.hold(["getLatestBlockhash"]);
    const running = gw.createBounty(createInput(), { signer: x.signer });
    await hold.reached;
    const asked = y.asked();
    const refused = rejection(gw.createBounty(createInput(), { signer: x.signer }));
    await refused;
    const other = await gw.createBounty(createInput(), { signer: y.signer });
    hold.release();
    const first = await running;
    expect(other.bounty).not.toBe(first.bounty);
    expect(y.asked()).toBe(asked + 1);
    const refusedOp = t.events.find(
      (e) => e.type === "operation.finished" && e.error?.kind === "create-pending",
    );
    expect(refusedOp?.type === "operation.finished" && refusedOp.outcome).toBe("failed");
    expect(w.bountiesOnChain().sort()).toEqual([first.bounty, other.bounty].sort());
  });

  it("is free again once the first create has ended, also after it failed", async () => {
    const w = await adapterWorld();
    const creator = await w.actor("creator");
    const gw = w.gateway();
    await rejection(gw.createBounty(createInput({ winners: 0 }), { signer: creator.signer }));
    const created = await gw.createBounty(createInput(), { signer: creator.signer });
    expect(w.bountiesOnChain()).toEqual([created.bounty]);
  });
});

describe("when the browser refuses storage", () => {
  it("onRecorded hears 'memory', before anything is signed, and the create waits for what it returns", async () => {
    const storage = new TestStorage();
    storage.refuseWrites = true;
    const w = await adapterWorld({ storage });
    const creator = await w.actor("creator");
    const gw = w.gateway();
    const order: string[] = [];
    creator.onSign = () => order.push("sign");
    let heard: CreateRecorded | null = null;
    await gw.createBounty(createInput(), {
      signer: creator.signer,
      onRecorded: async (r) => {
        heard = r;
        order.push("recorded:start");
        expect(creator.asked()).toBe(0);
        expect(w.net.count("sendTransaction")).toBe(0);
        await new Promise((resolve) => setTimeout(resolve, 40));
        order.push("recorded:end");
      },
    });
    expect((heard as CreateRecorded | null)?.storage).toBe("memory");
    expect(order).toEqual(["recorded:start", "recorded:end", "sign"]);
  });

  it("a rejection of onRecorded signs nothing, and the memory record keeps the id for this page", async () => {
    const storage = new TestStorage();
    storage.refuseWrites = true;
    const w = await adapterWorld({ storage });
    const creator = await w.actor("creator");
    const gw = w.gateway();
    const recorded: CreateRecorded[] = [];
    const error = await rejection(
      gw.createBounty(createInput(), {
        signer: creator.signer,
        onRecorded: async (r) => {
          recorded.push(r);
          throw new Error("the user does not accept a record in memory only");
        },
      }),
    );
    expect(detail(error)).toEqual({ kind: "cancelled" });
    expect(creator.asked()).toBe(0);
    expect(w.net.count("sendTransaction")).toBe(0);
    expect(w.net.count("getLatestBlockhash")).toBe(0);
    const next = await gw.createBounty(createInput(), {
      signer: creator.signer,
      onRecorded: (r) => void recorded.push(r),
    });
    expect(next.id).toBe(recorded[0]?.id);
    expect(recorded.map((r) => r.storage)).toEqual(["memory", "memory"]);
  });

  it("an unknown outcome in memory still ties the next create of this page to the id", async () => {
    const storage = new TestStorage();
    storage.refuseWrites = true;
    const w = await adapterWorld({ storage });
    const creator = await w.actor("creator");
    const first = await unknownNotLanded(w, creator);
    expect(first.recorded.storage).toBe("memory");
    const second = await first.gateway.createBounty(createInput(), { signer: creator.signer });
    expect(second.bounty).toBe(first.bounty);
    expect(w.bountiesOnChain()).toEqual([first.bounty]);
  });
});
