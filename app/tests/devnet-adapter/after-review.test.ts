/**
 * Spec 7.2 "How a call ends", 8 "Devnet" ("Refreshing", "What a closed account
 * no longer tells") and the contract of `getBounty`:
 * - a commit or a reveal that was signed, sent and expired, with the phase over
 *   by then, ends as `expired` with `phaseOver: true`, never as a precheck or
 *   anything that says nothing was sent;
 * - `getBounty` for an account with a wrong version, size or discriminator is an
 *   error, not null; null only for not-found;
 * - a kept status that crossed a deadline causes one new read, not one per tick;
 * - an answer at a lower slot is never returned or shown over a newer one, for a
 *   bounty, a solver's status and the list;
 * - for a solver's Submission, a Bounty that is back in the second answer
 *   decides nothing.
 */

import type { Address, Signature } from "@solana/kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChainError } from "../../src/chain/errors.ts";
import { failureText } from "../../src/features/activity/narrator.ts";
import { describeError } from "../../src/features/bounty/errors.ts";
import {
  type Actor,
  type AdapterWorld,
  adapterWorld,
  createInput,
  GAP,
  PROGRAM_ID,
  rejection,
  SOLUTION,
  setupAdapterEnv,
  submissionOf,
  trace,
} from "../helpers/adapter/world.ts";

setupAdapterEnv();

const REFRESH = 20_000;

describe("signed, sent and expired, with the phase over", () => {
  for (const kind of ["commit", "reveal"] as const) {
    it(`a ${kind} ends as expired with phaseOver, not as a precheck, and its signatures are known`, async () => {
      const w = await adapterWorld();
      const gw = w.gateway();
      const t = trace(gw);
      const [creator, solver] = await Promise.all([w.actor("creator"), w.actor("solver")]);
      const created = await gw.createBounty(createInput({ winners: 1 }), {
        signer: creator.signer,
      });
      await gw.getBounty(created.bounty);
      if (kind === "reveal") {
        await gw.commit({ bounty: created.bounty, solution: SOLUTION }, { signer: solver.signer });
        w.setUnix(created.commitDeadline + GAP + 1);
        await gw.getSolverStatus(created.bounty, solver.address);
      }
      const over = kind === "commit" ? created.commitDeadline + 1 : created.revealDeadline + 1;
      // Nothing reaches the chain; at the first send the phase ends.
      w.net.dropSendsWhen(() => true);
      let first = true;
      w.net.beforeSend(async () => {
        if (!first) return;
        first = false;
        w.setUnix(over);
      });
      const run =
        kind === "commit"
          ? gw.commit({ bounty: created.bounty, solution: SOLUTION }, { signer: solver.signer })
          : gw.reveal({ bounty: created.bounty }, { signer: solver.signer });
      const error = await rejection(run);
      expect(error).toBeInstanceOf(ChainError);
      const detail = (error as ChainError).detail;
      expect(detail).toMatchObject({ kind: "expired", phaseOver: true });
      const signed = t.events.filter((e) => e.type === "tx.signed");
      expect(signed.length).toBeGreaterThanOrEqual(1);
      expect(w.base.exists(await submissionOf(created.bounty, solver.address))).toBe(
        kind === "reveal",
      );
      const finished = t.events[t.events.length - 1];
      expect(finished).toMatchObject({ type: "operation.finished" });
      expect(finished?.type === "operation.finished" && finished.error?.kind).toBe("expired");
    });
  }
});

describe("getBounty for a malformed account", () => {
  async function corrupt(change: (data: Uint8Array) => Uint8Array) {
    const w = await adapterWorld();
    const creator = await w.actor("creator");
    const created = await w.gateway().createBounty(createInput(), { signer: creator.signer });
    const data = w.base.dataOf(created.bounty);
    w.base.setRaw(created.bounty, PROGRAM_ID, change(Uint8Array.from(data)));
    return { w, bounty: created.bounty };
  }

  it("is null only for an address that holds nothing", async () => {
    const w = await adapterWorld();
    const gw = w.gateway();
    const creator = await w.actor("creator");
    const created = await gw.createBounty(createInput(), { signer: creator.signer });
    expect(await w.gateway().getBounty(created.bounty)).not.toBeNull();
    w.base.remove(created.bounty);
    expect(await w.gateway().getBounty(created.bounty)).toBeNull();
  });

  const cases: [string, (d: Uint8Array) => Uint8Array][] = [
    ["a wrong size, shorter", (d) => d.slice(0, d.length - 1)],
    ["a wrong size, longer", (d) => Uint8Array.from([...d, 0])],
    ...(
      [
        [0, "discriminator"],
        [1, "version"],
        [3, "asset"],
      ] as const
    ).map(([i, what]): [string, (d: Uint8Array) => Uint8Array] => [
      `a changed ${what} (byte ${i})`,
      (d) => {
        d[i] = (d[i] ?? 0) ^ 0xff;
        return d;
      },
    ]),
  ];
  for (const [label, change] of cases) {
    it(`${label} is an error, not null`, async () => {
      const { w, bounty } = await corrupt(change);
      const error = await rejection(w.gateway().getBounty(bounty));
      expect(error).toBeInstanceOf(ChainError);
      expect((error as ChainError).detail.kind).not.toBe("not-found");
    });
  }
});

describe("a deadline crossed by a kept status", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("causes one new read, however many clock ticks follow before it ends", async () => {
    const w = await adapterWorld();
    const gw = w.gateway();
    const creator = await w.actor("creator");
    const created = await gw.createBounty(createInput(), { signer: creator.signer });
    await gw.listBounties();
    await gw.getClock();
    w.net.clearLog();
    w.setUnix(created.commitDeadline + GAP + 1);
    const hold = w.net.hold(["getProgramAccounts"], 1);
    await gw.getClock(); // crosses the deadline: the kept status is read again
    const first = gw.listBounties();
    await hold.reached;
    // Ticks while the new read runs, and screens asking meanwhile, add nothing.
    const others: Promise<unknown>[] = [];
    for (let i = 0; i < 5; i++) {
      w.advance(1);
      await gw.getClock();
      others.push(gw.listBounties());
    }
    hold.release();
    await Promise.all([first, ...others]);
    expect(w.net.count("getProgramAccounts")).toBe(1);
    // And once read after the deadline, later ticks do not read again.
    for (let i = 0; i < 5; i++) {
      w.advance(1);
      await gw.getClock();
      await gw.listBounties();
    }
    expect(w.net.count("getProgramAccounts")).toBe(1);
  });
});

describe("a lower slot never shows over a newer one", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** One bounty; a lagging node's answer from before one commit; the commit seen by the reader. */
  async function lagging(byThisTab: boolean) {
    const w = await adapterWorld();
    const reader = w.gateway();
    const creator = await w.actor("creator");
    const solver = await w.actor("solver");
    const created = await reader.createBounty(createInput(), { signer: creator.signer });
    await reader.listBounties();
    const submission = await submissionOf(created.bounty, solver.address);
    const stale = await w.net.capture([created.bounty, submission], w.slot());
    w.advance(2);
    const actor = byThisTab ? reader : w.gateway();
    await actor.getBounty(created.bounty);
    await actor.commit({ bounty: created.bounty, solution: SOLUTION }, { signer: solver.signer });
    // The reader has seen the newer state.
    await vi.advanceTimersByTimeAsync(REFRESH + 1);
    const listed = await reader.listBounties();
    expect(listed[0]?.status.commits).toBe(1);
    expect(
      (await reader.getSolverStatus(created.bounty, solver.address))?.submission,
    ).not.toBeNull();
    await vi.advanceTimersByTimeAsync(REFRESH + 1);
    w.net.serveStale(stale);
    return { w, reader, created, solver, creator };
  }

  const settled = <T>(p: Promise<T>) =>
    p.then(
      (value) => ({ value }) as const,
      (error: unknown) => ({ error }) as const,
    );

  for (const byThisTab of [true, false]) {
    const who = byThisTab ? "after an action of this tab" : "seen from another tab's action";
    it(`the list, ${who}`, async () => {
      const { reader } = await lagging(byThisTab);
      const r = await settled(reader.listBounties());
      if ("value" in r) expect(r.value[0]?.status.commits).toBe(1);
      else expect(r.error).toBeInstanceOf(ChainError);
    });

    it(`the bounty page, ${who}`, async () => {
      const { reader, created } = await lagging(byThisTab);
      const r = await settled(reader.getBounty(created.bounty));
      if ("value" in r) expect(r.value?.status.commits).toBe(1);
      else expect(r.error).toBeInstanceOf(ChainError);
    });

    it(`the solver's status, ${who}`, async () => {
      const { reader, created, solver } = await lagging(byThisTab);
      const r = await settled(reader.getSolverStatus(created.bounty, solver.address));
      if ("value" in r) {
        expect(r.value?.submission).not.toBeNull();
        expect(r.value?.outcome).toBe("pending");
      } else expect(r.error).toBeInstanceOf(ChainError);
    });
  }
});

describe("a Bounty that is back in the second answer decides nothing", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A transport whose first answer that holds the Bounty and the clock says the Bounty is not there. */
  async function flaky(w: AdapterWorld, bounty: Address) {
    let armed = false;
    const inner = w.net.transport;
    const transport = {
      ...inner,
      async getAccounts(
        ...args: Parameters<typeof inner.getAccounts>
      ): ReturnType<typeof inner.getAccounts> {
        const read = await inner.getAccounts(...args);
        const [addresses] = args;
        if (armed && addresses.length === 3 && addresses[1] === bounty) {
          armed = false;
          return { ...read, value: read.value.map((v, i) => (i === 1 ? null : v)) };
        }
        return read;
      },
    };
    return {
      transport,
      arm: () => {
        armed = true;
      },
    };
  }

  async function setup() {
    const w = await adapterWorld();
    const creator = await w.actor("creator");
    const solver: Actor = await w.actor("solver");
    const created = await w.gateway().createBounty(createInput(), { signer: creator.signer });
    const f = await flaky(w, created.bounty);
    const gw = w.gateway({ transport: f.transport });
    await gw.getBounty(created.bounty);
    await gw.commit({ bounty: created.bounty, solution: SOLUTION }, { signer: solver.signer });
    return { w, gw, f, created, solver };
  }

  it("keeps what was known", async () => {
    const { gw, f, created, solver } = await setup();
    const known = await gw.getSolverStatus(created.bounty, solver.address);
    expect(known?.outcome).toBe("pending");
    await vi.advanceTimersByTimeAsync(REFRESH + 1);
    f.arm();
    const r = await gw.getSolverStatus(created.bounty, solver.address).then(
      (value) => ({ value }) as const,
      (error: unknown) => ({ error }) as const,
    );
    if ("value" in r) {
      expect(r.value?.outcome).toBe("pending");
      expect(r.value?.submission).not.toBeNull();
    } else expect(r.error).toBeInstanceOf(ChainError);
  });

  it("with nothing known (a new gateway) it does not say the submission is closed", async () => {
    const { w, f, created, solver, gw } = await setup();
    // This browser has recorded the Submission, and the reload knows nothing else.
    await gw.getSolverStatus(created.bounty, solver.address);
    const fresh = w.gateway({ transport: f.transport });
    f.arm();
    const r = await fresh.getSolverStatus(created.bounty, solver.address).then(
      (value) => ({ value }) as const,
      (error: unknown) => ({ error }) as const,
    );
    if ("value" in r) {
      expect(["closed-unknown", "won-paid", "missed", "not-a-winner", "none"]).not.toContain(
        r.value?.outcome,
      );
    } else expect(r.error).toBeInstanceOf(ChainError);
  });
});

describe("what the node showed of earlier versions, then expiry", () => {
  const COMPUTE = {
    raw: "ComputationalBudgetExceeded",
    instructionIndex: 0,
    customCode: null,
    summary: "exceeded CUs meter at BPF instruction",
  };

  /**
   * A node that never lets a transaction through, and tells the first signature's story: a failure
   * that landed, or a `processed` status seen once. Every later version is dropped and expires.
   * `atSecond` runs when the second version is first sent.
   */
  function scripted(
    w: AdapterWorld,
    first: "failed" | "processed",
    hooks: { onFirstStatus?: () => void; atSecond?: () => void } = {},
  ) {
    const inner = w.net.transport;
    const sigs: Signature[] = [];
    let told = false;
    const transport = {
      ...inner,
      async sendTransaction(_tx: unknown, signature: Signature) {
        if (!sigs.includes(signature)) {
          sigs.push(signature);
          if (sigs.length === 2) hooks.atSecond?.();
        }
        return { preflight: "passed" as const };
      },
      async getSignatureStatuses(
        ...args: Parameters<typeof inner.getSignatureStatuses>
      ): ReturnType<typeof inner.getSignatureStatuses> {
        const real = await inner.getSignatureStatuses(...args);
        const [signatures] = args;
        const statuses = real.statuses.map((status, i) => {
          if (signatures[i] !== sigs[0] || told) return status;
          if (first === "failed") {
            told = true;
            return { slot: w.slot(), confirmationStatus: "confirmed" as const, err: COMPUTE };
          }
          told = true;
          hooks.onFirstStatus?.();
          return { slot: w.slot(), confirmationStatus: "processed" as const, err: null };
        });
        return { ...real, statuses };
      },
    };
    return { transport, sigs };
  }

  const detailOf = (error: unknown) => {
    expect(error).toBeInstanceOf(ChainError);
    return (error as ChainError).detail;
  };

  /** What both texts say about the fee. */
  function expectFeeSaid(error: unknown) {
    const detail = detailOf(error);
    const texts = [describeError(error).summary, failureText(detail)];
    for (const text of texts) {
      expect(text).not.toMatch(/no fee was paid/i);
      expect(text).not.toMatch(/Nothing changed on-chain, and no fee/i);
      expect(text).toMatch(/fee of an earlier attempt/i);
    }
  }

  it("a create whose first version landed as a failure and later ones expired: expired, fee paid (a commit goes on until its deadline, so it ends only with the phase over, below)", async () => {
    const w = await adapterWorld();
    const creator = await w.actor("creator");
    const { transport } = scripted(w, "failed");
    const gw = w.gateway({ transport });
    const error = await rejection(gw.createBounty(createInput(), { signer: creator.signer }));
    expect(detailOf(error)).toMatchObject({ kind: "expired", feePaid: true });
    expectFeeSaid(error);
  });

  it("with the phase over as well, phaseOver and feePaid are both set", async () => {
    const w = await adapterWorld();
    const creator = await w.actor("creator");
    const solver = await w.actor("solver");
    const created = await w.gateway().createBounty(createInput(), { signer: creator.signer });
    const { transport } = scripted(w, "failed", {
      atSecond: () => w.setUnix(created.commitDeadline + 1),
    });
    const gw = w.gateway({ transport });
    await gw.getBounty(created.bounty);
    const error = await rejection(
      gw.commit({ bounty: created.bounty, solution: SOLUTION }, { signer: solver.signer }),
    );
    expect(detailOf(error)).toMatchObject({ kind: "expired", feePaid: true, phaseOver: true });
    expect(describeError(error).summary).toMatch(/phase it needed is over/);
    expectFeeSaid(error);
  });

  it("a version once seen as processed, dropped and expired, with the commit deadline over: expired with phaseOver, not a precheck", async () => {
    const w = await adapterWorld();
    const creator = await w.actor("creator");
    const solver = await w.actor("solver");
    const created = await w.gateway().createBounty(createInput(), { signer: creator.signer });
    const { transport } = scripted(w, "processed", {
      onFirstStatus: () => w.setUnix(created.commitDeadline + 1),
    });
    const gw = w.gateway({ transport });
    await gw.getBounty(created.bounty);
    const error = await rejection(
      gw.commit({ bounty: created.bounty, solution: SOLUTION }, { signer: solver.signer }),
    );
    const detail = detailOf(error);
    expect(detail.kind).not.toBe("precheck");
    expect(detail).toMatchObject({ kind: "expired", phaseOver: true });
    expect(detail).not.toHaveProperty("feePaid");
    expect(describeError(error).summary).not.toMatch(/Nothing was sent/);
  });
});

describe("the text of an unknown create", () => {
  const unknown = new ChainError({
    kind: "outcome-unknown",
    action: "create-bounty",
    signatures: ["5".repeat(64)],
    bounty: "11111111111111111111111111111112" as Address,
  });

  for (const memoryOnly of [false, true]) {
    it(`says that Create again cannot deposit twice only until the app has told the person (${memoryOnly ? "memory only" : "stored"})`, () => {
      const text = describeError(unknown, { memoryOnly }).summary;
      expect(text).toMatch(/until the app has told you that the bounty exists/i);
      if (!memoryOnly) expect(text).toMatch(/in this tab or another/i);
      // The promise is conditional: it is never made without the condition.
      const promise = text.indexOf("cannot deposit twice");
      expect(promise).toBeGreaterThan(-1);
      expect(text.toLowerCase().lastIndexOf("until the app has told you", promise)).toBeGreaterThan(
        -1,
      );
    });
  }
});
