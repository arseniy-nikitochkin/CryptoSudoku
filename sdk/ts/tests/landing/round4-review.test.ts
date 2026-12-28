/**
 * Remarks of the review of round 4 (spec 7.2): what a repeated create reports, the address read
 * after its failure, an abort during that read and during the Submission read after a failed
 * reveal, a status node that keeps showing a stale `processed` status, and no listener left on a
 * caller's signal when `AbortSignal.any` is missing.
 */

import type { Address } from "@solana/kit";
import { describe, expect, it } from "vitest";
import {
  AbortedError,
  BountyExistsError,
  OutcomeUnknownError,
  TransactionFailedError,
} from "../../src/index.ts";
import { rejection, SOLUTION_A } from "../support/fake/fixtures.ts";
import { clientFor, limitedScenario, revealScenario, scenario } from "../support/fake/scenario.ts";
import { type Failure, type Fate, programFailure } from "../support/fake/world.ts";

const NO_HANG = { timeout: 10_000 };

type Created = Awaited<ReturnType<typeof limitedScenario>>;

/**
 * A create that ends unknown (dropped, aborted), and what a second call with the same `id` needs:
 * the address of that bounty and a template of its account.
 */
async function afterUnknownCreate() {
  const s = await limitedScenario("create");
  // The second call signs while the first may still land: the Bounty's address makes that safe (7.2).
  s.world.allowViolations = true;
  s.world.policy = () => ({ kind: "drop" });
  const controller = new AbortController();
  s.world.after(1_000, () => controller.abort());
  const unknown = (await rejection(s.run({ signal: controller.signal }))) as OutcomeUnknownError & {
    bounty: Address;
  };
  expect(unknown).toBeInstanceOf(OutcomeUnknownError);
  const template = await s.world.getAccount(s.bounty.address, { commitment: "processed" });
  const account = { ...(template.value as NonNullable<typeof template.value>) };
  return { s, bounty: unknown.bounty, account: { ...account, address: unknown.bounty } };
}

function placeBounty(s: Created, bounty: Address, account: object, visible: "all" | "now"): void {
  s.world.setAccount(bounty, account as never, visible);
}

// ---------------------------------------------------------------------------------------- 1, 2

describe("a create repeated with the same id (7.2 How a call ends)", () => {
  const createFailure = (): Failure => programFailure(6003, 2);

  it(
    "its transaction lands with an error because the first landed before it: the address, the signature, landed, the cause",
    NO_HANG,
    async () => {
      const { s, bounty, account } = await afterUnknownCreate();
      const failure = createFailure();
      s.world.policy = (): Fate => {
        placeBounty(s, bounty, account, "all");
        return { kind: "land", err: failure };
      };
      const before = s.world.signatures.length;
      const error = await rejection(s.run());
      expect(error).toBeInstanceOf(BountyExistsError);
      const exists = error as BountyExistsError & {
        signature: string | null;
        landed: boolean;
        cause: unknown;
      };
      expect(exists.bounty).toBe(bounty);
      expect(s.world.signatures).toHaveLength(before + 1);
      expect(exists.signature).toBe(s.world.signatures.at(-1));
      expect(exists.landed).toBe(true);
      expect(exists.cause).toBeInstanceOf(TransactionFailedError);
      expect((exists.cause as TransactionFailedError).landed).toBe(true);
      expect((exists.cause as TransactionFailedError).signature).toBe(exists.signature);
      expect(exists.message).not.toMatch(/nothing was sent/i);
    },
  );

  it(
    "its simulation fails because the first landed before it: the signature, landed false, the cause",
    NO_HANG,
    async () => {
      const { s, bounty, account } = await afterUnknownCreate();
      const failure = createFailure();
      s.world.policy = (): Fate => {
        placeBounty(s, bounty, account, "all");
        return { kind: "preflight-failed", failure };
      };
      const before = s.world.signatures.length;
      const error = await rejection(s.run());
      expect(error).toBeInstanceOf(BountyExistsError);
      const exists = error as BountyExistsError & {
        signature: string | null;
        landed: boolean;
        cause: unknown;
      };
      expect(exists.bounty).toBe(bounty);
      expect(s.world.signatures).toHaveLength(before + 1);
      expect(exists.signature).toBe(s.world.signatures.at(-1));
      expect(exists.landed).toBe(false);
      expect(exists.cause).toBeInstanceOf(TransactionFailedError);
      expect((exists.cause as TransactionFailedError).landed).toBe(false);
      expect(exists.message).not.toMatch(/nothing was sent/i);
    },
  );

  it("the Bounty is found before signing: no signature, nothing signed", NO_HANG, async () => {
    const { s, bounty, account } = await afterUnknownCreate();
    placeBounty(s, bounty, account, "all");
    const before = s.world.signatures.length;
    const sentBefore = s.world.sent.length;
    const error = await rejection(s.run());
    expect(error).toBeInstanceOf(BountyExistsError);
    expect((error as BountyExistsError & { signature: unknown }).signature).toBeNull();
    expect((error as BountyExistsError).bounty).toBe(bounty);
    expect(s.world.signatures).toHaveLength(before);
    expect(s.world.sent).toHaveLength(sentBefore);
  });

  it.each([true, false])(
    "the address read after the landed failure comes from a lagging node (it honours the minimum slot: %s): still BountyExistsError",
    NO_HANG,
    async (honor) => {
      const { s, bounty, account } = await afterUnknownCreate();
      s.world.honorMinContextSlot = honor;
      const failure = createFailure();
      s.world.policy = (): Fate => ({
        kind: "land",
        err: failure,
        // The first version's Bounty is written in the block of this landing, so a read that is
        // older than the landing does not see it.
        effect: (w) => w.setAccount(bounty, account as never, "now"),
      });
      // After the landing, confirmed reads come from a node five blocks behind it.
      s.world.accountLagFn = ({ commitment }) =>
        commitment === "confirmed" && s.world.landedSignatures().length > 0 ? 5 : 0;
      const error = await rejection(s.run());
      expect(error).toBeInstanceOf(BountyExistsError);
      expect((error as BountyExistsError).bounty).toBe(bounty);
    },
  );
});

// ------------------------------------------------------------------------------------------ 3

describe("an abort during the read that follows a landed failure reports that failure (7.2 How a call ends)", () => {
  it(
    "create: the address read is aborted, and the failure of the create is reported, not AbortedError",
    NO_HANG,
    async () => {
      const s = await limitedScenario("create");
      const failure = programFailure(6003, 2);
      s.world.policy = (): Fate => ({
        kind: "land",
        err: failure,
        // The next read of an account hangs, and nothing but the abort ends it.
        effect: (w) => {
          w.holdTimeouts = true;
          w.hangRequests(1, ["getAccount", "getAccounts"]);
        },
      });
      const reached = s.world.hangReached();
      const controller = new AbortController();
      const outcome = rejection(s.run({ signal: controller.signal }));
      await reached;
      controller.abort();
      const error = await outcome;
      expect(error).not.toBeInstanceOf(AbortedError);
      expect(error).toBeInstanceOf(TransactionFailedError);
      expect((error as TransactionFailedError).landed).toBe(true);
    },
  );

  it(
    "reveal: the Submission read after a failed reveal instruction is aborted, and that failure is reported",
    NO_HANG,
    async () => {
      const s = await revealScenario();
      const owner: Failure = {
        raw: { InstructionError: [2, "IllegalOwner"] },
        instructionIndex: 2,
        customCode: null,
        summary: "Instruction 2 failed: IllegalOwner",
      };
      s.world.policy = (): Fate => ({
        kind: "land",
        err: owner,
        effect: (w) => {
          w.holdTimeouts = true;
          w.hangRequests(1, ["getAccount", "getAccounts"]);
        },
      });
      const reached = s.world.hangReached();
      const controller = new AbortController();
      const outcome = rejection(
        clientFor(s).sudokuBounty.reveal(
          { bounty: s.bounty.address, claim: false },
          { signal: controller.signal },
        ),
      );
      await reached;
      controller.abort();
      const error = await outcome;
      expect(error).not.toBeInstanceOf(AbortedError);
      expect(error).toBeInstanceOf(TransactionFailedError);
      expect((error as TransactionFailedError).landed).toBe(true);
    },
  );
});

// ------------------------------------------------------------------------------------------ 4

describe("a status node stuck below the needed slot that keeps showing a stale status (7.2 Resending)", () => {
  /** The transaction lands, but the status node stays at the block it landed in. */
  const stuckAtLanding =
    (confirmAfterBlocks?: number): (() => Fate) =>
    () => ({
      kind: "land",
      ...(confirmAfterBlocks === undefined ? {} : { confirmAfterBlocks }),
      effect: (w) => {
        w.statusPinnedHeight = w.processedHeight;
      },
    });

  it(
    "a close that shows only `processed`: no proof of expiry, so the call ends as unknown after about two minutes",
    NO_HANG,
    async () => {
      const s = await limitedScenario("close");
      s.world.policy = stuckAtLanding();
      const error = await rejection(s.run());
      expect(error).toBeInstanceOf(OutcomeUnknownError);
      expect(s.world.signatures).toHaveLength(1);
      // The transaction expires after about 75 seconds; the proof then gets two minutes.
      expect(s.world.now / 1000).toBeGreaterThanOrEqual(120);
      expect(s.world.now / 1000).toBeLessThanOrEqual(75 + 120 + 40);
    },
  );

  it("a commit that shows only `processed`: unknown at its deadline", NO_HANG, async () => {
    const s = await scenario({ commitIn: 600 });
    s.world.policy = stuckAtLanding();
    const error = await rejection(
      clientFor(s).sudokuBounty.commit({ bounty: s.bounty.address, solution: SOLUTION_A }),
    );
    expect(error).toBeInstanceOf(OutcomeUnknownError);
    expect(s.world.signatures).toHaveLength(1);
    expect(s.world.now / 1000).toBeGreaterThan(300);
    expect(s.world.now / 1000).toBeLessThanOrEqual(700);
  });

  it(
    "the same stale answer showing `confirmed` is a landing: the close succeeds",
    NO_HANG,
    async () => {
      const s = await limitedScenario("close");
      s.world.policy = stuckAtLanding(0);
      await s.run();
      expect(s.world.signatures).toHaveLength(1);
      expect(s.world.landedSignatures()).toEqual(s.world.signatures);
    },
  );
});

// ------------------------------------------------------------------------------------------ 5

describe("without AbortSignal.any, reads on one caller signal leave no listener on it (7.2 Failed reads)", () => {
  /** Counts the listeners that are on `signal` now. */
  function watch(signal: AbortSignal): () => number {
    const live = new Set<string>();
    const ids = new Map<EventListenerOrEventListenerObject, number>();
    const key = (type: string, listener: EventListenerOrEventListenerObject) => {
      if (!ids.has(listener)) ids.set(listener, ids.size);
      return `${type}#${ids.get(listener)}`;
    };
    const add = signal.addEventListener.bind(signal);
    const remove = signal.removeEventListener.bind(signal);
    signal.addEventListener = ((type: string, listener: never, options?: unknown) => {
      live.add(key(type, listener));
      return add(type, listener, options as never);
    }) as typeof signal.addEventListener;
    signal.removeEventListener = ((type: string, listener: never, options?: unknown) => {
      live.delete(key(type, listener));
      return remove(type, listener, options as never);
    }) as typeof signal.removeEventListener;
    return () => live.size;
  }

  async function without<T>(run: () => Promise<T>): Promise<T> {
    const original = AbortSignal.any;
    Object.defineProperty(AbortSignal, "any", {
      value: undefined,
      configurable: true,
      writable: true,
    });
    try {
      return await run();
    } finally {
      Object.defineProperty(AbortSignal, "any", {
        value: original,
        configurable: true,
        writable: true,
      });
    }
  }

  it("thirty reads, then a commit that lands, on the same signal", NO_HANG, async () => {
    const s = await scenario();
    const controller = new AbortController();
    const listeners = watch(controller.signal);
    const client = clientFor(s).sudokuBounty;
    await without(async () => {
      for (let i = 0; i < 30; i++) {
        await client.listSubmissions({ bounty: s.bounty.address }, { signal: controller.signal });
      }
      await client.commit(
        { bounty: s.bounty.address, solution: SOLUTION_A },
        { signal: controller.signal },
      );
    });
    expect(s.world.landedSignatures()).toEqual(s.world.signatures);
    expect(listeners()).toBe(0);
  });
});
