/**
 * Spec 7.2 "Compute limit" and "Priority fee", and 6 row 20: the start price,
 * the floor, doubling, and each cap, in total lamports.
 */

import { findSubmissionPda } from "@sudoku-bounty/client";
import { describe, expect, it } from "vitest";
import { PROGRAM, rejection, SOLUTION_A } from "../support/fake/fixtures.ts";
import { clientFor, limitedScenario, revealScenario, scenario } from "../support/fake/scenario.ts";
import { priorityLamports } from "../support/fake/wire.ts";
import { bySigning, type FakeWorld } from "../support/fake/world.ts";

type Scn = Awaited<ReturnType<typeof scenario>>;

const BIG = 10n ** 15n;
const commit = (
  s: Scn,
  options: Parameters<ReturnType<typeof clientFor>["sudokuBounty"]["commit"]>[1] = {},
) => clientFor(s).sudokuBounty.commit({ bounty: s.bounty.address, solution: SOLUTION_A }, options);

function firstTx(world: FakeWorld) {
  const tx = world.sent[0]?.parsed;
  if (!tx || tx.priceMicroLamports === null || tx.computeUnitLimit === null) {
    throw new Error("The first transaction has no compute budget instructions.");
  }
  return { price: tx.priceMicroLamports, limit: tx.computeUnitLimit };
}

describe("the starting price", () => {
  it.each([
    [[5000n, 5000n, 5000n, 5000n, 5000n, 5000n, 5000n, 5000n], 5_500n],
    [[1000n, 1000n, 5000n, 5000n, 5000n, 5000n, 5000n, 5000n], 5_500n],
    [[2000n, 2000n, 2000n, 2000n], 2_200n],
  ])("is 10% above the 75th percentile of the recent fees (case %#)", async (fees, expected) => {
    const s = await scenario();
    s.world.fees = [...fees];
    await commit(s);
    expect(firstTx(s.world).price).toBe(expected);
  });

  it("asks for the recent fees of the Bounty account", async () => {
    const s = await scenario();
    await commit(s);
    expect(s.world.feeQueries[0]).toContain(s.bounty.address);
  });

  it.each([
    ["no recent fees", [] as bigint[], 1_000n],
    ["fees far below the floor", [1n, 2n, 3n, 4n], 1_000n],
    ["a 75th percentile whose 10% is just under the floor (909)", Array(8).fill(909n), 1_000n],
    ["a 75th percentile whose 10% is just over the floor (910)", Array(8).fill(910n), 1_001n],
  ])("is at least 1,000 micro-lamports: %s", async (_name, fees, expected) => {
    const s = await scenario();
    s.world.fees = fees;
    await commit(s);
    expect(firstTx(s.world).price).toBe(expected);
  });
});

describe("the compute limit", () => {
  it("is set explicitly, above the measured cost plus 10%, and well under the default 200,000", async () => {
    const s = await scenario();
    await commit(s);
    const { limit } = firstTx(s.world);
    const [, bump] = await findSubmissionPda(
      { bounty: s.bounty.address, solver: s.solver.address },
      { programAddress: PROGRAM },
    );
    expect(bump).toBeGreaterThan(200);
    // Measured: commit costs 2,722 units on a 4x4 board (docs/compute.md).
    expect(limit).toBeGreaterThanOrEqual(Math.ceil(2_722 * 1.1));
    expect(limit).toBeLessThan(200_000);
    // The compute budget instructions come first.
    expect(s.world.sent[0]?.parsed.instructions[0]?.data[0]).toBe(2);
    expect(s.world.sent[0]?.parsed.instructions[1]?.data[0]).toBe(3);
  });

  it("covers the measured cost of a reveal with its claim, plus 10%", async () => {
    const s = await revealScenario();
    await clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address });
    const { limit } = firstTx(s.world);
    expect(limit).toBeGreaterThanOrEqual(Math.ceil((3_672 + 869) * 1.1));
    expect(limit).toBeLessThan(200_000);
  });
});

describe("doubling and the cap, in total lamports", () => {
  it("doubles the price with each new signature and stops at the cap, sending at the cap", async () => {
    const s = await scenario();
    s.world.policy = bySigning(Array(6).fill({ kind: "drop" }), { kind: "land" });
    const cap = 20n;
    await commit(s, { maxPriorityFeeLamports: cap });
    expect(s.world.signatures).toHaveLength(7);
    const { limit } = firstTx(s.world);
    const ceiling = (cap * 1_000_000n) / BigInt(limit);
    let bound = false;
    s.world.signatures.forEach((sig, i) => {
      const price = s.world.sendsOf(sig)[0]?.parsed.priceMicroLamports ?? 0n;
      const wanted = 1_000n * 2n ** BigInt(i);
      expect(price).toBe(wanted < ceiling ? wanted : ceiling);
      expect(priorityLamports(price, limit)).toBeLessThanOrEqual(cap);
      if (wanted >= ceiling) {
        bound = true;
        // The transaction is sent at the cap, not below it.
        expect(priorityLamports(price, limit)).toBe(cap);
      }
    });
    expect(bound).toBe(true);
  });

  it("keeps a price that is exactly at the caller's cap and lowers one a lamport above it", async () => {
    // One solver, so one compute limit for all three commits.
    const s = await scenario();
    await commit(s);
    const { price, limit } = firstTx(s.world);
    const exact = priorityLamports(price, limit);
    await commit(s, { maxPriorityFeeLamports: exact });
    await commit(s, { maxPriorityFeeLamports: exact - 1n });
    const at = s.world.sendsOf(s.world.signatures[1] as never)[0]?.parsed;
    const below = s.world.sendsOf(s.world.signatures[2] as never)[0]?.parsed;
    expect(at?.priceMicroLamports).toBe(price);
    expect(below?.priceMicroLamports ?? price).toBeLessThan(price);
    expect(priorityLamports(below?.priceMicroLamports ?? 0n, below?.computeUnitLimit ?? 0)).toBe(
      exact - 1n,
    );
  });

  it("uses the caller's own cap instead of the default, above or below it", async () => {
    const small = await scenario({ prizePerWinner: 1_000_000_000n });
    small.world.fees = [BIG];
    await commit(small, { maxPriorityFeeLamports: 777n });
    const a = firstTx(small.world);
    expect(priorityLamports(a.price, a.limit)).toBe(777n);

    const large = await scenario({ prizePerWinner: 1_000_000_000n });
    large.world.fees = [BIG];
    await commit(large, { maxPriorityFeeLamports: 50_000_000n });
    const b = firstTx(large.world);
    expect(priorityLamports(b.price, b.limit)).toBe(50_000_000n);
  });

  it("caps the priority fee, not the base fee, and reports the fee that the transaction pays", async () => {
    const s = await scenario();
    s.world.fees = [BIG];
    const result = await commit(s, { maxPriorityFeeLamports: 1_234n });
    const { price, limit } = firstTx(s.world);
    expect(result.transaction?.feeLamports).toBe(5_000n + priorityLamports(price, limit));
    expect(priorityLamports(price, limit)).toBe(1_234n);
  });
});

describe("the default caps of spec 7.2", () => {
  // SOL bounty: min(max(prize_per_winner / 100, 5,000), 10,000,000) lamports.
  it.each([
    [1n, 5_000n],
    [100_000n, 5_000n],
    [499_999n, 5_000n],
    [500_000n, 5_000n],
    [500_099n, 5_000n],
    [500_100n, 5_001n],
    [600_000n, 6_000n],
    [999_999_999n, 9_999_999n],
    [1_000_000_000n, 10_000_000n],
    [1_000_000_099n, 10_000_000n],
    [1_000_000_100n, 10_000_000n],
    [10n ** 12n, 10_000_000n],
  ])("on a SOL bounty with a prize of %s per winner the cap is %s lamports", async (prize, cap) => {
    const s = await scenario({ prizePerWinner: prize });
    s.world.fees = [BIG];
    await commit(s);
    const { price, limit } = firstTx(s.world);
    expect(priorityLamports(price, limit)).toBe(cap);
  });

  it.each([1n, 1_000_000n, 10n ** 12n, 10n ** 18n])(
    "on a token bounty with %s per winner the cap is 10,000,000 lamports",
    async (prize) => {
      const s = await scenario({ asset: 1, prizePerWinner: prize });
      s.world.fees = [BIG];
      await commit(s);
      const { price, limit } = firstTx(s.world);
      expect(priorityLamports(price, limit)).toBe(10_000_000n);
    },
  );

  it("on a Token-2022 bounty the cap is also 10,000,000 lamports", async () => {
    const s = await scenario({ asset: 2, prizePerWinner: 5n });
    s.world.fees = [BIG];
    await commit(s);
    const { price, limit } = firstTx(s.world);
    expect(priorityLamports(price, limit)).toBe(10_000_000n);
  });

  it("does not lower a price that is under the cap", async () => {
    const s = await scenario({ prizePerWinner: 1_000_000_000n });
    s.world.fees = Array(8).fill(5_000n);
    await commit(s);
    expect(firstTx(s.world).price).toBe(5_500n);
  });

  it.each([
    [1_500_000n, 150_000n],
    [1_500_009n, 150_000n],
    [1_499_990n, 149_999n],
    [10_000n, 1_000n],
  ])(
    "for recoverRent, with %s lamports of rent returned, the cap is a tenth: %s",
    async (rent, cap) => {
      const s = await limitedScenario("recoverRent", { submissionLamports: rent });
      s.world.fees = [10n ** 18n];
      await s.run();
      const { price, limit } = firstTx(s.world);
      expect(priorityLamports(price, limit)).toBe(cap);
    },
  );
});

describe("threat model row 20: a crowded Bounty account", () => {
  it("a reveal under dropped transactions is resent, signed again with higher fees up to the cap, then stays at the cap until the deadline", async () => {
    const s = await revealScenario({ revealWindow: 900, prizePerWinner: 100_000n });
    s.world.fees = [BIG];
    s.world.policy = () => ({ kind: "drop" });
    const error = await rejection(clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address }));
    expect((error as { programError: string }).programError).toBe("RevealClosed");
    const { limit } = firstTx(s.world);
    expect(limit).toBeLessThan(200_000);
    expect(s.world.signatures.length).toBeGreaterThan(3);
    for (const sig of s.world.signatures) {
      const tx = s.world.sendsOf(sig)[0]?.parsed;
      expect(
        priorityLamports(tx?.priceMicroLamports ?? 0n, tx?.computeUnitLimit ?? 0),
      ).toBeLessThanOrEqual(5_000n);
      // Each version is resent before it expires.
      expect(s.world.sendsOf(sig).length).toBeGreaterThan(1);
    }
  });

  it("with modest recent fees the prices rise by doubling until the cap", async () => {
    const s = await revealScenario({ revealWindow: 3_000, prizePerWinner: 100_000n });
    s.world.policy = bySigning(Array(5).fill({ kind: "drop" }), { kind: "land" });
    await clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address });
    const prices = s.world.signatures.map(
      (sig) => s.world.sendsOf(sig)[0]?.parsed.priceMicroLamports ?? 0n,
    );
    expect(prices).toEqual([1_000n, 2_000n, 4_000n, 8_000n, 16_000n, 32_000n]);
  });
});
