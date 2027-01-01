// @vitest-environment node
/**
 * Proof mode on the devnet gateway (spec 8 "Proof mode", 7.5, 15.2, 15.10, 15.14, 15.15), through the
 * TypeScript SDK with the real provers, in the calling thread, against the devnet build of the real
 * program on LiteSVM (`target/deploy-devnet`, the one with the keys of schemes 1 to 4) and the real
 * token programs: create, prove and be paid for schemes 1 to 4 on a 4x4 board, the winners from
 * their records, the refusals before proving, a cancelled proof that sends nothing, an outcome that
 * is unknown, the recovery of the records' rent, and a token prize. A build without the schemes
 * (`target/deploy`) is the program that "does not have the scheme".
 */

import type { Address } from "@solana/kit";
import { circomGroth16 } from "@sudoku-bounty/prover-circom";
import type { SolutionProver } from "@sudoku-bounty/sdk";
import { arkworksGroth16 } from "@sudoku-bounty/sdk/provers/arkworks";
import { gnarkGroth16 } from "@sudoku-bounty/sdk/provers/gnark";
import { gnarkPlonk } from "@sudoku-bounty/sdk/provers/gnark-plonk";
import { describe, expect, it } from "vitest";
import { isChainError } from "../../src/chain/errors.ts";
import { describeError } from "../../src/features/bounty/errors.ts";
import type { AssetKind } from "../helpers/adapter/assets.ts";
import {
  adapterWorld,
  BOUNTY_SIZE,
  createInput,
  feesPaid,
  givens,
  PROGRAM_ID,
  rejection,
  setupAdapterEnv,
  solved,
  trace,
} from "../helpers/adapter/world.ts";

setupAdapterEnv();

const RECORD_SIZE = 75;
/** `docs/compute.md`, `submit_proof_sol`, 4x4: the measured cost is more than half of this. */
const MIN_UNITS = 50_000;
const SOLUTION = solved(2);

const PROVERS: Record<number, () => SolutionProver> = {
  1: () => arkworksGroth16({ worker: false }),
  2: () => gnarkGroth16({ worker: false }),
  3: () => circomGroth16({ worker: false }),
  4: () => gnarkPlonk({ worker: false }),
};

async function arrange(
  over: { provers?: readonly SolutionProver[]; build?: "plain" | "devnet"; asset?: AssetKind } = {},
) {
  const w = await adapterWorld({ build: over.build ?? "devnet" });
  const provers = over.provers ?? [1, 2, 3, 4].map((id) => (PROVERS[id] as () => SolutionProver)());
  const gw = w.gateway({ provers });
  const t = trace(gw);
  const creator = await w.actor("creator");
  const asset = await w.asset(over.asset ?? "sol");
  if (!asset.isSol) await asset.fund(creator.address, 1_000_000_000n);
  const prize = asset.isSol ? 100_000_000n : 5_000_000n;
  const create = (extra: Parameters<typeof createInput>[0] = {}) =>
    gw.createBounty(
      createInput({
        prize: asset.prize(prize),
        winners: 2,
        schedule: { expiresIn: 7_200 },
        mode: "proof",
        scheme: 1,
        ...extra,
      }),
      { signer: creator.signer },
    );
  return { w, gw, t, creator, asset, prize, create };
}

describe.each([1, 2, 3, 4] as const)(
  "scheme %i: create, prove and be paid, on a 4x4 board",
  (scheme) => {
    it("creates the bounty in proof mode with its scheme, proves with the real prover and is paid in one transaction", async () => {
      const { w, gw, t, prize, create } = await arrange();
      const created = await create({ scheme, winners: 1 });
      expect(created.commitDeadline).toBe(0);
      expect(created.revealDeadline).toBe(w.unix() + 7_200);
      const view = await gw.getBounty(created.bounty);
      expect(view?.account).toMatchObject({ mode: 1, scheme, commitDeadline: 0 });
      expect(view?.status.schedule.kind).toBe("proof");
      expect(view?.status.phase).toBe("open");
      expect(view?.winners).toEqual([]);

      const solver = await w.actor("solver");
      const lamports = w.svm.getBalance(solver.address) ?? 0n;
      const fees0 = feesPaid(t).get(solver.address) ?? 0n;
      const result = await gw.proveAndSubmit(
        { bounty: created.bounty, solution: SOLUTION },
        { signer: solver.signer },
      );
      expect(result).toMatchObject({
        scheme,
        proofBytes: scheme === 4 ? 624 : 192,
        prize,
        transactions: 1,
        alreadyWon: false,
        stub: false,
        simulated: false,
      });
      expect(result.computeUnits).toBeGreaterThan(MIN_UNITS);
      // Spec 15.16: PLONK's verifier alone costs about 378,000 units for 4x4, and the instruction
      // stays within half of the transaction's 1.4 million.
      if (scheme === 4) {
        expect(result.computeUnits).toBeGreaterThan(370_000);
        expect(result.computeUnits).toBeLessThanOrEqual(700_000);
      } else {
        expect(result.computeUnits).toBeLessThan(150_000);
      }
      expect(result.provingMs).toBeGreaterThan(0);
      const fee = (feesPaid(t).get(solver.address) ?? 0n) - fees0;
      // Paid at once: the prize, less the fee and the record's rent deposit.
      expect(w.svm.getBalance(solver.address)).toBe(
        lamports + prize - fee - w.base.rent(RECORD_SIZE),
      );
      // The one prize was the last: the bounty is closed to proofs, and the record lists the winner.
      const after = await gw.getBounty(created.bounty);
      expect(after?.status.phase).toBe("closed");
      expect(after?.winners.map((x) => [x.solver, x.paid])).toEqual([[solver.address, true]]);
      const status = await gw.getSolverStatus(created.bounty, solver.address);
      expect(status?.isWinner).toBe(true);
      expect(status?.outcome).toBe("won-paid");
      expect(status?.nextAction.kind).toBe("nothing");
      t.stop();
      w.dispose();
    });
  },
);

describe.each(["sol", "spl", "t22"] as const)(
  "scheme 1 lifecycle, %s prize: winners, refusals, close, recover rent",
  (kind) => {
    it("two winners are paid, the third is refused after expiry, the creator closes, the winners recover their rent", async () => {
      const { w, gw, t, creator, asset, prize, create } = await arrange({ asset: kind });
      const created = await create({ winners: 3 });
      const bounty = created.bounty;
      const [a, b, c] = [await w.actor("A"), await w.actor("B"), await w.actor("C")];

      // The solver's next action is to prove, before any win.
      expect((await gw.getSolverStatus(bounty, a.address))?.nextAction.kind).toBe("prove");

      const before = await asset.balance(a.address);
      // The page shows the bounty before it is solved, which is when the mint is read.
      await gw.getBounty(bounty);
      const ra = await gw.proveAndSubmit({ bounty, solution: SOLUTION }, { signer: a.signer });
      expect(ra).toMatchObject({ scheme: 1, prize, alreadyWon: false });
      if (!asset.isSol) expect(await asset.balance(a.address)).toBe(before + prize);
      // The result names the unit of its amounts, for the activity's words: SOL, or the mint with
      // the decimals the chain holds for it.
      const finishedProve = t.events.findLast(
        (e) => e.type === "operation.finished" && e.kind === "prove-and-submit",
      );
      expect(finishedProve?.type === "operation.finished" && finishedProve.result).toMatchObject(
        asset.isSol
          ? { asset: "SOL", decimals: 9 }
          : { asset: asset.mint, decimals: asset.decimals },
      );

      // A wallet that has won is told so and is sent nothing again.
      const sent = w.base.sent.length;
      const again = await gw
        .proveAndSubmit({ bounty, solution: SOLUTION }, { signer: a.signer })
        .then(
          (r) => ({ resolved: r }),
          (e: unknown) => ({ rejected: e }),
        );
      expect(w.base.sent.length).toBe(sent);
      // Before proving, a wallet that has won this instance is refused with a typed error (7.5).
      expect("rejected" in again).toBe(true);
      if ("rejected" in again) {
        expect(isChainError(again.rejected) && again.rejected.detail).toMatchObject({
          kind: "precheck",
          error: "AlreadyWon",
        });
      }

      const rb = await gw.proveAndSubmit({ bounty, solution: SOLUTION }, { signer: b.signer });
      expect(rb).toMatchObject({ prize, alreadyWon: false });

      // The winners, from their records, each paid; winners_len counts both.
      const view = await gw.getBounty(bounty);
      expect(view?.winners.map((x) => x.solver).sort()).toEqual([a.address, b.address].sort());
      expect(view?.winners.every((x) => x.paid)).toBe(true);
      expect(view?.account.winnersLen).toBe(2);
      expect(view?.status.phase).toBe("open");
      const mine = await gw.listSolverStatuses(a.address);
      expect(mine.map((s) => s.bounty)).toContain(bounty);

      // After the expiry: a third wallet is refused and nothing is sent for it.
      w.setUnix(created.revealDeadline + 1);
      const sentBefore = w.base.sent.length;
      const refused = await rejection(
        gw.proveAndSubmit({ bounty, solution: SOLUTION }, { signer: c.signer }),
      );
      expect(isChainError(refused) && refused.detail).toMatchObject({
        kind: "precheck",
        error: "BountyExpired",
      });
      expect(w.base.sent.length).toBe(sentBefore);
      expect((await gw.getSolverStatus(bounty, c.address))?.nextAction.kind).toBe("nothing");

      // The earlier win comes first (7.5 step 1): after the expiry the winner is told that it won,
      // as a notice and not as a failure, and not that the bounty expired.
      const winAfterExpiry = await rejection(
        gw.proveAndSubmit({ bounty, solution: SOLUTION }, { signer: a.signer }),
      );
      expect(isChainError(winAfterExpiry) && winAfterExpiry.detail).toMatchObject({
        kind: "precheck",
        error: "AlreadyWon",
      });
      expect(describeError(winAfterExpiry)).toMatchObject({ tone: "notice" });
      expect(describeError(winAfterExpiry).summary).toMatch(/already won/);
      expect(w.base.sent.length).toBe(sentBefore);

      // The creator takes back the one unwon prize and the bounty closes.
      const creatorBefore = await asset.balance(creator.address);
      const closed = await gw.closeBounty({ bounty }, { signer: creator.signer });
      expect(closed.closed).toBe(true);
      expect(w.base.exists(bounty)).toBe(false);
      if (!asset.isSol) expect(await asset.balance(creator.address)).toBe(creatorBefore + prize);

      // Closed: the winner is still told that it won, never that the bounty is gone.
      const sentClosed = w.base.sent.length;
      const winAfterClose = await rejection(
        gw.proveAndSubmit({ bounty, solution: SOLUTION }, { signer: a.signer }),
      );
      expect(isChainError(winAfterClose) && winAfterClose.detail).toMatchObject({
        kind: "precheck",
        error: "AlreadyWon",
      });
      expect(describeError(winAfterClose).tone).toBe("notice");
      // Another wallet is refused, and nothing is sent for it.
      await rejection(gw.proveAndSubmit({ bounty, solution: SOLUTION }, { signer: c.signer }));
      expect(w.base.sent.length).toBe(sentClosed);

      // The winners recover their records' rent, to the last lamport less the fee.
      for (const who of [a, b]) {
        expect((await gw.getSolverStatus(bounty, who.address))?.nextAction.kind).toBe(
          "close-submission",
        );
        const lamports = w.svm.getBalance(who.address) ?? 0n;
        const fees = feesPaid(t).get(who.address) ?? 0n;
        const recovered = await gw.closeSubmission({ bounty }, { signer: who.signer });
        expect(recovered.closed).toBe("winner-record");
        expect(recovered.rentReturned).toBe(w.base.rent(RECORD_SIZE));
        const fee = (feesPaid(t).get(who.address) ?? 0n) - fees;
        expect(w.svm.getBalance(who.address)).toBe(lamports + w.base.rent(RECORD_SIZE) - fee);
      }
      // Neither the bounty nor a record is left on the program.
      const left = w.svm.getProgramAccounts(PROGRAM_ID);
      expect(
        left.filter((x) => x.data.length === RECORD_SIZE || x.data.length === BOUNTY_SIZE),
      ).toEqual([]);
      t.stop();
      w.dispose();
    });
  },
);

describe("what is refused before a proof is made", () => {
  /** A prover that records that it was asked. */
  function counting() {
    let asked = 0;
    const inner = arkworksGroth16({ worker: false });
    const prover: SolutionProver = {
      scheme: 1,
      supports: (b) => inner.supports(b),
      prove: (input) => {
        asked++;
        return inner.prove(input);
      },
    };
    return { prover, asked: () => asked };
  }

  it("a wrong solution is refused with no proof made, no transaction and no fee", async () => {
    const { prover, asked } = counting();
    const { w, gw, create } = await arrange({ provers: [prover] });
    const created = await create();
    const solver = await w.actor("solver");
    const wrong = new Uint8Array(SOLUTION);
    wrong[0] = wrong[1] as number;
    const sent = w.base.sent.length;
    const lamports = w.svm.getBalance(solver.address);
    const error = await rejection(
      gw.proveAndSubmit({ bounty: created.bounty, solution: wrong }, { signer: solver.signer }),
    );
    expect(isChainError(error) && error.detail).toMatchObject({
      kind: "precheck",
      error: "InvalidSolution",
    });
    expect(asked()).toBe(0);
    expect(w.base.sent.length).toBe(sent);
    expect(w.svm.getBalance(solver.address)).toBe(lamports);
    w.dispose();
  });

  it("an expired bounty and a full one are refused before proving", async () => {
    const { prover, asked } = counting();
    const { w, gw, create } = await arrange({ provers: [prover] });
    const expired = await create();
    const full = await create({ winners: 1 });
    const [a, b] = [await w.actor("A"), await w.actor("B")];
    await gw.proveAndSubmit({ bounty: full.bounty, solution: SOLUTION }, { signer: a.signer });
    expect(asked()).toBe(1);
    const sent = w.base.sent.length;
    const fullError = await rejection(
      gw.proveAndSubmit({ bounty: full.bounty, solution: SOLUTION }, { signer: b.signer }),
    );
    expect(isChainError(fullError) && fullError.detail).toMatchObject({
      kind: "precheck",
      error: "BountyFull",
    });
    w.setUnix(expired.revealDeadline + 1);
    const expiredError = await rejection(
      gw.proveAndSubmit({ bounty: expired.bounty, solution: SOLUTION }, { signer: b.signer }),
    );
    expect(isChainError(expiredError) && expiredError.detail).toMatchObject({
      kind: "precheck",
      error: "BountyExpired",
    });
    expect(asked()).toBe(1);
    expect(w.base.sent.length).toBe(sent);
    w.dispose();
  });

  it("a scheme with no prover registered is refused before proving, with nothing sent", async () => {
    const { w, gw, create } = await arrange({ provers: [] });
    const created = await create();
    const solver = await w.actor("solver");
    const sent = w.base.sent.length;
    const error = await rejection(
      gw.proveAndSubmit({ bounty: created.bounty, solution: SOLUTION }, { signer: solver.signer }),
    );
    expect(isChainError(error) && error.detail).toMatchObject({
      kind: "client-check",
      check: "prover-required",
    });
    expect(w.base.sent.length).toBe(sent);
    w.dispose();
  });
});

describe("a proof cancelled while it is made, and an outcome that is not known", () => {
  it("cancelling sends nothing, and ends as cancelled, which the screens treat as quiet", async () => {
    let release: () => void = () => {};
    const real = arkworksGroth16({ worker: false });
    let started: () => void = () => {};
    const proving = new Promise<void>((resolve) => {
      started = resolve;
    });
    const slow: SolutionProver = {
      scheme: 1,
      supports: () => true,
      prove: async (input) => {
        started();
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return real.prove(input);
      },
    };
    const { w, gw, create } = await arrange({ provers: [slow] });
    const created = await create();
    const solver = await w.actor("solver");
    const sent = w.base.sent.length;
    const controller = new AbortController();
    const run = rejection(
      gw.proveAndSubmit(
        { bounty: created.bounty, solution: SOLUTION },
        { signer: solver.signer, signal: controller.signal },
      ),
    );
    await proving;
    controller.abort();
    release();
    const error = await run;
    expect(isChainError(error) && error.detail.kind).toBe("cancelled");
    expect(w.base.sent.length).toBe(sent);
    expect(w.bountiesOnChain()).toHaveLength(1);
    const status = await gw.getSolverStatus(created.bounty, solver.address);
    expect(status?.isWinner).toBe(false);
    w.dispose();
  });

  // Spec 8 "Solving": leaving the page or choosing another account cancels a proof only until it is
  // made. After that the transaction is sent and signed again like any other, so that a prize the
  // proof has earned is not lost.
  it.each([
    ["the proof is made", "proof.generated"],
    ["its transaction is sent", "tx.sent"],
  ] as const)(
    "a cancel when %s does not stop the transaction: it lands and pays",
    async (_when, eventType) => {
      const { w, gw, prize, create } = await arrange();
      const created = await create({ winners: 1 });
      const solver = await w.actor("solver");
      const lamports = w.svm.getBalance(solver.address) ?? 0n;
      const controller = new AbortController();
      const off = gw.subscribe((e) => {
        if (e.type === eventType) controller.abort();
      });
      const result = await gw.proveAndSubmit(
        { bounty: created.bounty, solution: SOLUTION },
        { signer: solver.signer, signal: controller.signal },
      );
      off();
      expect(controller.signal.aborted).toBe(true);
      expect(result).toMatchObject({ prize, alreadyWon: false, transactions: 1 });
      expect(w.svm.getBalance(solver.address) ?? 0n).toBeGreaterThan(lamports);
      const status = await gw.getSolverStatus(created.bounty, solver.address);
      expect(status?.outcome).toBe("won-paid");
      const winners = (await gw.getBounty(created.bounty))?.winners ?? [];
      expect(winners.map((x) => [x.solver, x.paid])).toEqual([[solver.address, true]]);
      w.dispose();
    },
  );

  it("a cancel before the proof is made still sends nothing, and the abort is not carried past the proof", async () => {
    const real = arkworksGroth16({ worker: false });
    let aborted: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      aborted = resolve;
    });
    const waiting: SolutionProver = {
      scheme: 1,
      supports: () => true,
      prove: async (input) => {
        await gate;
        // The caller's signal reaches the prover and stops it.
        expect(input.signal?.aborted).toBe(true);
        return real.prove(input);
      },
    };
    const { w, gw, create } = await arrange({ provers: [waiting] });
    const created = await create({ winners: 1 });
    const solver = await w.actor("solver");
    const sent = w.base.sent.length;
    const controller = new AbortController();
    const run = rejection(
      gw.proveAndSubmit(
        { bounty: created.bounty, solution: SOLUTION },
        { signer: solver.signer, signal: controller.signal },
      ),
    );
    controller.abort();
    aborted();
    const error = await run;
    expect(isChainError(error) && error.detail.kind).toBe("cancelled");
    expect(w.base.sent.length).toBe(sent);
    w.dispose();
  });
});

describe("a scheme the SDK does not know is refused before anything is sent (7.5)", () => {
  it.each([0, 6, 9, 65_001, 65_002, 65_003])(
    "creating with scheme %i sends nothing and is refused as UnsupportedScheme",
    async (scheme) => {
      const { w, create } = await arrange();
      const sent = w.base.sent.length;
      const error = await rejection(create({ scheme }));
      expect(isChainError(error) && error.detail).toMatchObject({
        kind: "precheck",
        error: "UnsupportedScheme",
      });
      expect(w.base.sent.length).toBe(sent);
      expect(w.bountiesOnChain()).toEqual([]);
      w.dispose();
    },
  );
});

describe("scheme 4 has no key for 16x16 (15.16)", () => {
  it("creating with scheme 4 on a 16x16 board sends nothing and is refused as UnsupportedScheme", async () => {
    const { w, create } = await arrange();
    const sent = w.base.sent.length;
    const error = await rejection(create({ scheme: 4, boxSide: 4, givens: givens(4) }));
    expect(isChainError(error) && error.detail).toMatchObject({
      kind: "precheck",
      error: "UnsupportedScheme",
    });
    expect(w.base.sent.length).toBe(sent);
    expect(w.bountiesOnChain()).toEqual([]);
    w.dispose();
  });
});

describe("scheme 5 has parameters for 4x4 alone (15.17)", () => {
  it.each([3, 4] as const)(
    "creating with scheme 5 on a %i-box board sends nothing and is refused as UnsupportedScheme",
    async (box) => {
      const { w, create } = await arrange();
      const sent = w.base.sent.length;
      const error = await rejection(create({ scheme: 5, boxSide: box, givens: givens(box) }));
      expect(isChainError(error) && error.detail).toMatchObject({
        kind: "precheck",
        error: "UnsupportedScheme",
      });
      expect(w.base.sent.length).toBe(sent);
      expect(w.bountiesOnChain()).toEqual([]);
      w.dispose();
    },
  );
});

describe("a program that does not have the scheme", () => {
  it("refuses a creation with UnsupportedScheme: the fee is paid, no bounty exists, and the screen says nothing was deposited", async () => {
    const { w, gw, creator, create } = await arrange({ build: "plain" });
    const lamports = w.svm.getBalance(creator.address) ?? 0n;
    const error = await rejection(create({ scheme: 1 }));
    expect(isChainError(error)).toBe(true);
    expect(isChainError(error) && error.detail).toMatchObject({
      kind: "program",
      error: "UnsupportedScheme",
      instruction: "create_bounty_sol",
    });
    expect(w.bountiesOnChain()).toEqual([]);
    // Only the fee left the creator's account.
    const after = w.svm.getBalance(creator.address) ?? 0n;
    expect(lamports - after).toBeLessThan(100_000n);
    expect(describeError(error).summary).toMatch(
      /does not accept this kind of bounty yet\. Nothing was deposited\./,
    );
    void gw;
    w.dispose();
  });
});

describe("what the solution never reaches", () => {
  it("is in no event, no stored record, and no log of a proof run", async () => {
    const { w, gw, t, create } = await arrange();
    const created = await create();
    const solver = await w.actor("solver");
    const logged: string[] = [];
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => {
      const original = console[m];
      console[m] = (...args: unknown[]) => {
        logged.push(args.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" "));
      };
      return () => {
        console[m] = original;
      };
    });
    try {
      await gw.proveAndSubmit(
        { bounty: created.bounty, solution: SOLUTION },
        { signer: solver.signer },
      );
    } finally {
      for (const restore of spies) restore();
    }
    const digits = [...SOLUTION].join("");
    const text = (v: unknown) =>
      JSON.stringify(v, (_k, x) =>
        typeof x === "bigint" ? x.toString() : x instanceof Uint8Array ? [...x].join("") : x,
      );
    // Events: not the bytes, not as digits, not as an array.
    const events = text(t.events);
    expect(events).not.toContain(digits);
    expect(events).not.toContain(JSON.stringify([...SOLUTION]));
    expect(events).not.toContain(JSON.stringify(Array.from(SOLUTION)).slice(1, -1));
    // Storage: nothing of the solution, and no entry of a stored solution for a proof-mode bounty.
    for (const key of w.storage.keys()) {
      expect(key).not.toMatch(/solution/);
      expect(w.storage.getItem(key) ?? "").not.toContain(digits);
      expect(w.storage.getItem(key) ?? "").not.toContain(JSON.stringify([...SOLUTION]));
    }
    expect(w.storage.keysWith("sudoku-bounty/devnet/solution/")).toEqual([]);
    // The program's accounts and the sent transactions hold no solution either (the proof hides it).
    for (const sent of w.base.sent) {
      expect(text(sent)).not.toContain(digits);
    }
    expect(logged.join("\n")).not.toContain(digits);
    w.dispose();
  });
});

describe("a transaction that loses the race after it was sent (7.2 step 4)", () => {
  type Arranged = Awaited<ReturnType<typeof arrange>>;
  /**
   * The solver's own gateway: its sends reach no node, and at the first one `rival` runs on the
   * real chain, so that the solver's version can no longer land when it is about to be signed again.
   */
  async function lostRace(
    rival: (a: Arranged, bounty: Address, gw: Arranged["gw"]) => Promise<void>,
  ) {
    const a = await arrange({ provers: [arkworksGroth16({ worker: false })] });
    const created = await a.create({ winners: 1 });
    const inner = a.w.net.transport;
    let first = true;
    const transport = {
      ...inner,
      async sendTransaction() {
        if (first) {
          first = false;
          await rival(a, created.bounty, a.gw);
        }
        return { preflight: "passed" as const };
      },
    };
    const mine = a.w.gateway({ provers: [arkworksGroth16({ worker: false })], transport });
    const solver = await a.w.actor("solver");
    await mine.getBounty(created.bounty);
    const error = await rejection(
      mine.proveAndSubmit(
        { bounty: created.bounty, solution: SOLUTION },
        { signer: solver.signer },
      ),
    );
    return { a, error };
  }

  it("the last prize went to someone else: the call says so, not that it ran out of time", async () => {
    const { a, error } = await lostRace(async ({ w }, bounty, gw) => {
      const other = await w.actor("rival");
      await gw.proveAndSubmit({ bounty, solution: SOLUTION }, { signer: other.signer });
    });
    expect(isChainError(error) && error.detail).toMatchObject({
      kind: "expired",
      bountyOver: "full",
    });
    expect(describeError(error).summary).toMatch(/last prize went to someone else/);
    expect(describeError(error).summary).not.toMatch(/phase it needed is over|deadline/);
    a.w.dispose();
  });

  it("the bounty was closed meanwhile: the call says so", async () => {
    // Fully won and closed by its creator before the expiry, which a bounty without a free slot allows.
    const { a, error } = await lostRace(async ({ w, creator }, bounty, gw) => {
      const other = await w.actor("rival");
      await gw.proveAndSubmit({ bounty, solution: SOLUTION }, { signer: other.signer });
      await gw.closeBounty({ bounty }, { signer: creator.signer });
    });
    expect(isChainError(error) && error.detail).toMatchObject({
      kind: "expired",
      bountyOver: "gone",
    });
    expect(describeError(error).summary).toMatch(/bounty was closed/);
    a.w.dispose();
  });
});
