// `solve` in proof mode (spec 7.5 "solve"): paid in one call for every asset of the token matrix,
// each refusal before proving with its typed error (the prover not called, nothing sent), `solve`
// on a commit-reveal bounty, and the prover interface (no prover, one that throws, a wrong proof, a
// wrong length, an abort while proving and after signing). The proofs come from the real provers,
// made once per file; `proof-real-prover.test.ts` runs the real prover in the call.

import type { Address } from "@solana/kit";
import { describe, expect, it } from "vitest";
import {
  AbortedError,
  InvalidAccountError,
  InvalidBoardError,
  InvalidStateError,
  OutcomeUnknownError,
  type ProgressReport,
  ProverError,
  ProverRequiredError,
  TokenAccountError,
  TransactionFailedError,
  WrongPhaseError,
} from "../../src/index.ts";
import { ASSET_KINDS } from "../support/svm/assets.ts";
import { brokenSolution } from "../support/svm/boards.ts";
import { rejectsWith } from "../support/svm/expect.ts";
import {
  api,
  createProofBounty,
  EXPIRY,
  expectWin,
  PROOF_LENGTH,
  type ProofSetup,
  proofFor,
  proofSetup,
  recordAddress,
  stubProver,
  WINNER_RECORD_SIZE,
} from "../support/svm/proof.ts";
import { NOW, SPL_TOKEN, TOKEN_2022 } from "../support/svm/world.ts";

const types = (reports: readonly ProgressReport[]) => reports.map((r) => r.type);

/** Nothing was proved, signed or sent. */
function expectNothingHappened(s: ProofSetup) {
  expect(s.calls?.inputs ?? [], "the prover was called").toHaveLength(0);
  expect(s.spy.sends, "a transaction was sent").toHaveLength(0);
  expect(types(s.spy.reports)).not.toContain("proving");
  expect(types(s.spy.reports)).not.toContain("signed");
}

describe("solve is paid in one call", () => {
  for (const kind of ASSET_KINDS) {
    it(`${kind}: it proves, submits and is paid, and the balances move by exactly one prize and one record`, async () => {
      const s = await proofSetup({ kind, winners: 2 });
      const created = await createProofBounty(s);
      const solver = s.people[0]?.address as Address;
      const result = await api(s, 0).solve(
        { bounty: created.bounty, solution: s.solution },
        { onProgress: s.spy.progress },
      );
      if (result?.mode !== "proof") throw new Error("expected a proof-mode result");
      expect(result.alreadyWon).toBe(false);
      expect(result.prize).toBe(s.prize);
      expect(result.scheme).toBe(1);
      expect(result.proofBytes).toBe(PROOF_LENGTH);
      expect(result.provingMs).toBeGreaterThanOrEqual(0);
      expect(result.winnerRecord).toBe(await recordAddress(created.bounty, solver));
      expect(result.signature).not.toBeNull();
      expect(result.signatures).toHaveLength(1);
      expect(result.feeLamports).toBeGreaterThan(0n);

      expectWin(s, created, solver);
      await s.ledger.check("after the win");
      // One transaction, one proof; the prover was asked once.
      expect(s.spy.versions()).toHaveLength(1);
      expect(s.calls?.inputs).toHaveLength(1);
      expect(s.world.dataOf(result.winnerRecord)).toHaveLength(WINNER_RECORD_SIZE);
      const status = await s.reader.sudokuBounty.getStatus(created.bounty);
      expect(status.winnersLen).toBe(1);
      expect(status.claimed).toBe(1);
      expect(status.unpaidWinners).toBe(0);
      expect(status.commits).toBe(0);
    });
  }

  for (const kind of ["spl", "t22"] as const) {
    it(`${kind}: the solver's associated token account is created in the same transaction when it is missing, and used when it exists`, async () => {
      const s = await proofSetup({ kind, solvers: 2, winners: 2 });
      const created = await createProofBounty(s);
      const [a, b] = s.people;
      const ataA = (await s.asset.ata(a?.address as Address)) as Address;
      expect(s.world.exists(ataA)).toBe(false);
      await api(s, 0).solve({ bounty: created.bounty, solution: s.solution });
      expect(s.world.exists(ataA)).toBe(true);
      expect(s.world.tokenBalance(ataA)).toBe(s.prize);
      expect(s.spy.versions()).toHaveLength(1);

      // The second solver already has an account with a balance: it is paid into it.
      await s.asset.fund(b?.address as Address, 7n);
      const ataB = (await s.asset.ata(b?.address as Address)) as Address;
      await api(s, 1).solve({ bounty: created.bounty, solution: s.solution });
      expect(s.world.tokenBalance(ataB)).toBe(7n + s.prize);
      expect(s.world.tokenBalance(created.vault as Address)).toBe(0n);
    });
  }

  for (const kind of ASSET_KINDS) {
    it(`${kind}: all N winners are paid and the creator closes at once`, async () => {
      const s = await proofSetup({ kind, solvers: 2, winners: 2 });
      const created = await createProofBounty(s);
      for (const [i, person] of s.people.entries()) {
        await api(s, i).solve({ bounty: created.bounty, solution: s.solution });
        expectWin(s, created, person.address);
      }
      await s.ledger.check("after both wins");
      const before = s.world.lamportsOf(s.creator.address);
      const closed = await s.creatorClient.sudokuBounty.closeBounty({ bounty: created.bounty });
      expect(closed.signature).toBeDefined();
      expect(s.world.exists(created.bounty)).toBe(false);
      if (created.vault !== null) expect(s.world.exists(created.vault)).toBe(false);
      // All prizes were paid: the creator gets only the rent deposits back.
      const vaultRent = created.vault === null ? 0n : s.world.rent(165);
      expect(s.world.lamportsOf(s.creator.address) - before).toBeGreaterThanOrEqual(
        created.rentBounty,
      );
      expect(s.world.lamportsOf(s.creator.address) - before).toBeLessThanOrEqual(
        created.rentBounty + vaultRent * 2n,
      );
      // The winners' records outlive the bounty.
      for (const person of s.people) {
        expect(s.world.exists(await recordAddress(created.bounty, person.address))).toBe(true);
      }
    });
  }

  it("the last second before the expiry still wins; the expiry itself is refused", async () => {
    const s = await proofSetup({ solvers: 2 });
    const created = await createProofBounty(s);
    s.world.setUnix(BigInt(EXPIRY - 1));
    const won = await api(s, 0).solve({
      bounty: created.bounty,
      solution: s.solution,
    });
    expect(won?.mode).toBe("proof");
    s.world.setUnix(BigInt(EXPIRY));
    const e = await rejectsWith(
      api(s, 1).solve({ bounty: created.bounty, solution: s.solution }) as never,
      WrongPhaseError,
    );
    expect(e.programError).toBe("BountyExpired");
    expect(e.closedAt).toBe(EXPIRY);
  });
});

describe("each refusal before proving", () => {
  async function ready(options: Parameters<typeof proofSetup>[0] = {}) {
    const s = await proofSetup(options);
    const created = await createProofBounty(s);
    s.spy.sends.length = 0;
    s.spy.reports.length = 0;
    return { s, created };
  }

  it("an expired bounty: WrongPhaseError BountyExpired", async () => {
    const { s, created } = await ready();
    s.world.setUnix(BigInt(EXPIRY) + 1n);
    const e = await rejectsWith(
      api(s, 0).solve(
        { bounty: created.bounty, solution: s.solution },
        { onProgress: s.spy.progress },
      ) as never,
      WrongPhaseError,
    );
    expect(e.programError).toBe("BountyExpired");
    expect(e.action).toBe("solve");
    expectNothingHappened(s);
  });

  it("a full bounty: InvalidStateError bounty-full", async () => {
    const s = await proofSetup({ solvers: 2, winners: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    await api(s, 0).solve({ bounty: created.bounty, solution: s.solution });
    s.spy.sends.length = 0;
    s.spy.reports.length = 0;
    const before = s.calls?.inputs.length;
    const e = await rejectsWith(
      api(s, 1).solve(
        { bounty: created.bounty, solution: s.solution },
        { onProgress: s.spy.progress },
      ) as never,
      InvalidStateError,
    );
    expect(e.reason).toBe("bounty-full");
    expect(e.programError).toBe("BountyFull");
    expect(s.calls?.inputs.length).toBe(before);
    expect(s.spy.sends).toHaveLength(0);
    expect(types(s.spy.reports)).not.toContain("proving");
  });

  it("a wallet that has won this instance: InvalidStateError already-won", async () => {
    const s = await proofSetup({ solvers: 1, winners: 2 });
    const created = await createProofBounty(s);
    await api(s, 0).solve({ bounty: created.bounty, solution: s.solution });
    s.spy.sends.length = 0;
    s.spy.reports.length = 0;
    const before = s.calls?.inputs.length;
    const e = await rejectsWith(
      api(s, 0).solve(
        { bounty: created.bounty, solution: s.solution },
        { onProgress: s.spy.progress },
      ) as never,
      InvalidStateError,
    );
    expect(e.reason).toBe("already-won");
    expect(e.programError).toBe("AlreadyWon");
    expectWin(s, created, s.people[0]?.address as Address);
    expect(s.calls?.inputs.length).toBe(before);
    expect(s.spy.sends).toHaveLength(0);
    await s.ledger.check("nothing more was paid");
  });

  const wrongSolutions: [string, (s: Uint8Array) => Uint8Array, InvalidBoardError["reason"]][] = [
    ["a grid that breaks a rule", () => brokenSolution(2), "repeat"],
    [
      "a cell that is not from 1 to n",
      (s) => Uint8Array.from(s, (v, i) => (i === 1 ? 5 : v)),
      "out-of-range",
    ],
    ["a blank cell", (s) => Uint8Array.from(s, (v, i) => (i === 1 ? 0 : v)), "empty"],
    ["one cell too few", (s) => s.slice(0, s.length - 1), "length"],
    ["one cell too many", (s) => Uint8Array.from([...s, 1]), "length"],
    ["no cells", () => new Uint8Array(0), "length"],
  ];
  for (const [label, change, reason] of wrongSolutions) {
    it(`a wrong solution (${label}): InvalidBoardError ${reason}`, async () => {
      const { s, created } = await ready();
      const e = await rejectsWith(
        api(s, 0).solve(
          { bounty: created.bounty, solution: change(s.solution) },
          { onProgress: s.spy.progress },
        ) as never,
        InvalidBoardError,
      );
      expect(e.reason).toBe(reason);
      expectNothingHappened(s);
    });
  }

  it("a valid grid that differs from a given: InvalidBoardError given-mismatch", async () => {
    const { s, created } = await ready();
    // Swap two values everywhere (1 <-> 2): still a valid grid, but it no longer fits the givens.
    const swapped = Uint8Array.from(s.solution, (v) => (v === 1 ? 2 : v === 2 ? 1 : v));
    const e = await rejectsWith(
      api(s, 0).solve(
        { bounty: created.bounty, solution: swapped },
        { onProgress: s.spy.progress },
      ) as never,
      InvalidBoardError,
    );
    expect(e.reason).toBe("given-mismatch");
    expectNothingHappened(s);
  });

  it("no registered prover: ProverRequiredError naming the scheme and the board size", async () => {
    const { s, created } = await ready({ prover: null });
    const e = await rejectsWith(
      api(s, 0).solve(
        { bounty: created.bounty, solution: s.solution },
        { onProgress: s.spy.progress },
      ) as never,
      ProverRequiredError,
    );
    expect([e.scheme, e.boxSide]).toEqual([1, 2]);
    expectNothingHappened(s);
  });

  it("a prover of another scheme, and one that does not support the board size, do not count", async () => {
    const other = stubProver(2, () => new Uint8Array(PROOF_LENGTH));
    const one = await ready({ prover: other.prover });
    await rejectsWith(
      api(one.s, 0).solve({
        bounty: one.created.bounty,
        solution: one.s.solution,
      }) as never,
      ProverRequiredError,
    );
    const narrow = stubProver(
      1,
      () => new Uint8Array(PROOF_LENGTH),
      (side) => side !== 2,
    );
    const two = await ready({ prover: narrow.prover });
    await rejectsWith(
      api(two.s, 0).solve({
        bounty: two.created.bounty,
        solution: two.s.solution,
      }) as never,
      ProverRequiredError,
    );
    expect(other.calls.inputs).toHaveLength(0);
    expect(narrow.calls.inputs).toHaveLength(0);
    expect(one.s.spy.sends).toHaveLength(0);
    expect(two.s.spy.sends).toHaveLength(0);
  });

  for (const [kind, program] of [
    ["spl", SPL_TOKEN],
    ["t22", TOKEN_2022],
  ] as const) {
    it(`${kind}: a frozen token account of the solver is refused as a claim refuses it`, async () => {
      const s = await proofSetup({ kind, freeze: true });
      const created = await createProofBounty(s);
      const solver = s.people[0]?.address as Address;
      const ata = await s.world.tokenAccount(program, s.asset.mint as Address, solver);
      await s.world.freeze(program, s.asset.mint as Address, ata, s.asset.freezeAuthority as never);
      s.spy.sends.length = 0;
      const e = await rejectsWith(
        api(s, 0).solve(
          { bounty: created.bounty, solution: s.solution },
          { onProgress: s.spy.progress },
        ) as never,
        TokenAccountError,
      );
      expect(e.reason).toBe("frozen");
      expect(e.role).toBe("destination");
      expect(e.account).toBe(ata);
      expectNothingHappened(s);
    });
  }

  it("a bounty that is gone: InvalidAccountError not-found, nothing proved", async () => {
    const { s } = await ready();
    const gone = s.people[1]?.address as Address;
    const e = await rejectsWith(
      api(s, 0).solve({ bounty: gone, solution: s.solution }) as never,
      InvalidAccountError,
    );
    expect(e.reason).toBe("not-found");
    expectNothingHappened(s);
  });

  it("an input that is not an address or not bytes is refused", async () => {
    const { s } = await ready();
    await expect(
      api(s, 0).solve({ bounty: 5 as never, solution: s.solution }),
    ).rejects.toMatchObject({ kind: "invalid-input" });
    await expect(
      api(s, 0).solve({
        bounty: s.people[0]?.address as Address,
        solution: [1] as never,
      }),
    ).rejects.toMatchObject({ kind: "invalid-input" });
    expectNothingHappened(s);
  });
});

describe("solve on a commit-reveal bounty", () => {
  it("is a commit: the result says so, the solution is stored, the prover is not used, and reveal goes on", async () => {
    const s = await proofSetup({ solvers: 1 });
    const created = await s.creatorClient.sudokuBounty.createBounty({
      board: s.board,
      prize: s.asset.prize(s.prize),
      winners: 1,
      schedule: { commitFor: 600, revealFor: 7_200 },
    });
    expect(created.mode).toBe("commit-reveal");
    const result = await api(s, 0).solve(
      { bounty: created.bounty, solution: s.solution },
      { onProgress: s.spy.progress },
    );
    expect(result?.mode).toBe("commit-reveal");
    expect(s.calls?.inputs).toHaveLength(0);
    expect(types(s.spy.reports)).not.toContain("proving");
    const status = await s.reader.sudokuBounty.getStatus(created.bounty, {
      solver: s.people[0]?.address as Address,
    });
    expect(status.mode).toBe("commit-reveal");
    expect(status.commits).toBe(1);
    if (status.mode !== "commit-reveal") throw new Error("unreachable");
    expect(status.solver?.submission?.state).toBe(1);

    s.world.setUnix(NOW + 600n + 60n);
    await api(s, 0).reveal({ bounty: created.bounty });
    expect(s.world.lamportsOf(s.people[0]?.address as Address)).toBeGreaterThan(
      99_000_000_000n + s.prize - 10_000_000n,
    );
  });

  it("needs no prover at all", async () => {
    const s = await proofSetup({ solvers: 1, prover: null });
    const created = await s.creatorClient.sudokuBounty.createBounty({
      board: s.board,
      prize: s.asset.prize(s.prize),
      winners: 1,
      schedule: { commitFor: 600, revealFor: 7_200 },
    });
    const result = await api(s, 0).solve({
      bounty: created.bounty,
      solution: s.solution,
    });
    expect(result?.mode).toBe("commit-reveal");
  });
});

describe("the prover interface", () => {
  async function withProver(
    fn: Parameters<typeof stubProver>[1],
    options: Parameters<typeof proofSetup>[0] = {},
  ) {
    const stub = stubProver(1, fn);
    const s = await proofSetup({ ...options, prover: stub.prover });
    const created = await createProofBounty(s);
    s.spy.sends.length = 0;
    return { s, created, stub };
  }

  it("is given the statement: the bounty's givens, the caller's solution and wallet, the box side and the abort signal", async () => {
    const controller = new AbortController();
    const { s, created, stub } = await withProver(async (input) =>
      proofFor(1, input).then((p) => new Uint8Array(p)),
    );
    await api(s, 0).solve(
      { bounty: created.bounty, solution: s.solution },
      { signal: controller.signal },
    );
    expect(stub.calls.inputs).toHaveLength(1);
    const input = stub.calls.inputs[0];
    expect(input?.boxSide).toBe(2);
    expect(input?.wallet).toBe(s.people[0]?.address);
    expect(Array.from(stub.calls.seen[0]?.givens ?? [])).toEqual(Array.from(s.givens));
    expect(Array.from(stub.calls.seen[0]?.solution ?? [])).toEqual(Array.from(s.solution));
    expect(input?.signal).toBe(controller.signal);
  });

  it("a prover that throws: ProverError with the original as its cause, nothing sent, and the next call works", async () => {
    const boom = new Error("the key did not load");
    let failing = true;
    const { s, created } = await withProver((input) => {
      if (failing) throw boom;
      return proofFor(1, input);
    });
    const e = await rejectsWith(
      api(s, 0).solve(
        { bounty: created.bounty, solution: s.solution },
        { onProgress: s.spy.progress },
      ) as never,
      ProverError,
    );
    expect(e.cause).toBe(boom);
    expect(e.message).toContain("the key did not load");
    expect([e.scheme, e.boxSide]).toEqual([1, 2]);
    expect(s.spy.sends).toHaveLength(0);
    expect(types(s.spy.reports)).toContain("proving");
    expect(types(s.spy.reports)).not.toContain("proved");
    const last = s.spy.reports.at(-1);
    expect(last).toMatchObject({ type: "outcome", outcome: "failed", signatures: [] });
    await s.ledger.check("nothing moved");
    failing = false;
    const result = await api(s, 0).solve({
      bounty: created.bounty,
      solution: s.solution,
    });
    expect(result?.mode).toBe("proof");
  });

  it("a prover that rejects with something that is not an Error is still a ProverError", async () => {
    const { s, created } = await withProver(() => Promise.reject("plain text") as never);
    const e = await rejectsWith(
      api(s, 0).solve({ bounty: created.bounty, solution: s.solution }) as never,
      ProverError,
    );
    expect(e.cause).toBe("plain text");
    expect(s.spy.sends).toHaveLength(0);
  });

  const nothing: [string, () => unknown][] = [
    ["no bytes", () => new Uint8Array(0)],
    ["a string", () => "proof"],
    ["an array of numbers", () => Array.from({ length: PROOF_LENGTH }, () => 1)],
    ["undefined", () => undefined],
  ];
  for (const [label, make] of nothing) {
    it(`a prover that returns ${label}: ProverError, nothing sent`, async () => {
      const { s, created } = await withProver(make as never);
      await rejectsWith(
        api(s, 0).solve({ bounty: created.bounty, solution: s.solution }) as never,
        ProverError,
      );
      expect(s.spy.sends).toHaveLength(0);
    });
  }

  it("a proof for another wallet is sent and the program refuses it: InvalidProof, nothing paid, nothing recorded", async () => {
    const s0 = await proofSetup({ solvers: 2 });
    const [a, b] = s0.people;
    const forB = await proofFor(1, {
      boxSide: 2,
      givens: s0.givens,
      solution: s0.solution,
      wallet: b?.address as Address,
    });
    const { s, created } = await withProver(() => new Uint8Array(forB));
    const e = await rejectsWith(
      api(s, 0).solve({ bounty: created.bounty, solution: s.solution }) as never,
      TransactionFailedError,
    );
    expect(e.programError).toEqual({ name: "InvalidProof", code: 6038 });
    expect(e.landed).toBe(true);
    expect(s.spy.versions()).toHaveLength(1);
    await s.ledger.check("nothing was paid");
    expect(s.world.exists(await recordAddress(created.bounty, a?.address as Address))).toBe(false);
    const status = await s.reader.sudokuBounty.getStatus(created.bounty);
    expect(status.winnersLen).toBe(0);
  });

  const lengths: [number, string, number][] = [
    [PROOF_LENGTH - 1, "InvalidProofLength", 6036],
    [PROOF_LENGTH + 1, "InvalidProofLength", 6036],
    [1, "InvalidProofLength", 6036],
    [PROOF_LENGTH * 2, "InvalidProofLength", 6036],
  ];
  for (const [length, name, code] of lengths) {
    it(`a proof of ${length} bytes: the program answers ${name}`, async () => {
      const { s, created } = await withProver(() => Uint8Array.from({ length }, (_, i) => i));
      const e = await rejectsWith(
        api(s, 0).solve({
          bounty: created.bounty,
          solution: s.solution,
        }) as never,
        TransactionFailedError,
      );
      expect(e.programError).toEqual({ name, code });
      await s.ledger.check("nothing was paid");
    });
  }

  it("192 bytes that are no points: InvalidProofPoint", async () => {
    const { s, created } = await withProver(() => new Uint8Array(PROOF_LENGTH));
    const e = await rejectsWith(
      api(s, 0).solve({ bounty: created.bounty, solution: s.solution }) as never,
      TransactionFailedError,
    );
    expect(e.programError).toEqual({ name: "InvalidProofPoint", code: 6037 });
  });

  it("a proof with one byte changed is refused: the program, not the SDK, decides", async () => {
    const s0 = await proofSetup({ solvers: 1 });
    const good = await proofFor(1, {
      boxSide: 2,
      givens: s0.givens,
      solution: s0.solution,
      wallet: s0.people[0]?.address as Address,
    });
    // The last byte belongs to C: a change gives a different point or no point.
    const bad = Uint8Array.from(good, (v, i) => (i === PROOF_LENGTH - 1 ? v ^ 1 : v));
    const { s, created } = await withProver(() => new Uint8Array(bad));
    const e = await rejectsWith(
      api(s, 0).solve({ bounty: created.bounty, solution: s.solution }) as never,
      TransactionFailedError,
    );
    expect(["InvalidProof", "InvalidProofPoint"]).toContain(e.programError?.name);
  });

  it("an abort while proving ends the call at once with AbortedError; nothing is signed, so nothing is unknown", async () => {
    const controller = new AbortController();
    let started!: () => void;
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    const { s, created, stub } = await withProver(
      (input) =>
        new Promise<Uint8Array>((_, reject) => {
          started();
          input.signal?.addEventListener("abort", () => reject(new AbortedError()));
        }),
    );
    const call = api(s, 0).solve(
      { bounty: created.bounty, solution: s.solution },
      { signal: controller.signal, onProgress: s.spy.progress },
    );
    const settled = (call as Promise<unknown>).then(
      () => null,
      (error: unknown) => error,
    );
    await running;
    controller.abort();
    const error = await settled;
    expect(error).toBeInstanceOf(AbortedError);
    expect(error).not.toBeInstanceOf(OutcomeUnknownError);
    expect(stub.calls.inputs).toHaveLength(1);
    expect(s.spy.sends).toHaveLength(0);
    expect(types(s.spy.reports)).not.toContain("signed");
    expect(types(s.spy.reports)).not.toContain("proved");
    expect(s.spy.reports.at(-1)).toMatchObject({ type: "outcome", outcome: "failed" });
    await s.ledger.check("nothing moved");
  });

  it("an abort ends the call at once even when the prover ignores the signal; its late proof is not used", async () => {
    const controller = new AbortController();
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const s0 = await proofSetup({ solvers: 1 });
    const late = await proofFor(1, {
      boxSide: 2,
      givens: s0.givens,
      solution: s0.solution,
      wallet: s0.people[0]?.address as Address,
    });
    const { s, created } = await withProver(async () => {
      await hold;
      return new Uint8Array(late);
    });
    const call = api(s, 0).solve(
      { bounty: created.bounty, solution: s.solution },
      { signal: controller.signal },
    );
    const settled = (call as Promise<unknown>).then(
      () => null,
      (error: unknown) => error,
    );
    // Let the call reach the prover, then abort while it is still holding.
    await new Promise((resolve) => setTimeout(resolve, 20));
    controller.abort();
    expect(await settled).toBeInstanceOf(AbortedError);
    release();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(s.spy.sends).toHaveLength(0);
    await s.ledger.check("nothing moved");
  });

  it("a signal that is already aborted ends the call at once and sends nothing", async () => {
    const { s, created, stub } = await withProver((input) => proofFor(1, input));
    const controller = new AbortController();
    controller.abort();
    await rejectsWith(
      api(s, 0).solve(
        { bounty: created.bounty, solution: s.solution },
        { signal: controller.signal },
      ) as never,
      AbortedError,
    );
    expect(s.spy.sends).toHaveLength(0);
    expect(stub.calls.inputs).toHaveLength(0);
  });

  it("an abort after signing: OutcomeUnknownError with the signature, and the prize is paid at most once", async () => {
    const controller = new AbortController();
    const { s, created } = await withProver((input) => proofFor(1, input));
    const outcome = await (
      api(s, 0).solve(
        { bounty: created.bounty, solution: s.solution },
        {
          signal: controller.signal,
          onProgress(report) {
            s.spy.progress(report);
            if (report.type === "signed") controller.abort();
          },
        },
      ) as Promise<unknown>
    ).then(
      () => null,
      (error: unknown) => error,
    );
    expect(outcome).toBeInstanceOf(OutcomeUnknownError);
    const signed = s.spy.reports.flatMap((r) => (r.type === "signed" ? [r.signature] : []));
    expect(signed).toHaveLength(1);
    expect((outcome as OutcomeUnknownError).attempts.map((a) => a.signature)).toEqual(signed);
    expect(s.spy.reports.at(-1)).toMatchObject({ type: "outcome", outcome: "unknown" });
    // Whether it landed is not known to the call; the chain holds at most one win.
    const status = await s.reader.sudokuBounty.getStatus(created.bounty);
    expect(status.winnersLen).toBeLessThanOrEqual(1);
    // Calling again ends with exactly one prize paid, whichever way it went.
    await api(s, 0)
      .solve({ bounty: created.bounty, solution: s.solution })
      .catch((error: unknown) => {
        expect(error).toBeInstanceOf(InvalidStateError);
      });
    expectWin(s, created, s.people[0]?.address as Address);
    await s.ledger.check("exactly one prize");
  });

  it("an abort after the transaction was sent and landed: OutcomeUnknownError, and a second call finds the win", async () => {
    const controller = new AbortController();
    const { s, created } = await withProver((input) => proofFor(1, input));
    const outcome = await (
      api(s, 0).solve(
        { bounty: created.bounty, solution: s.solution },
        {
          signal: controller.signal,
          onProgress(report) {
            s.spy.progress(report);
            if (report.type === "sent") controller.abort();
          },
        },
      ) as Promise<unknown>
    ).then(
      () => null,
      (error: unknown) => error,
    );
    expect(outcome).toBeInstanceOf(OutcomeUnknownError);
    expectWin(s, created, s.people[0]?.address as Address);
    await s.ledger.check("the version that was sent landed");
    const again = await rejectsWith(
      api(s, 0).solve({
        bounty: created.bounty,
        solution: s.solution,
      }) as never,
      InvalidStateError,
    );
    expect(again.reason).toBe("already-won");
    await s.ledger.check("still exactly one prize");
  });
});

describe("a win outlives the expiry, the full bounty and the closed bounty (spec 7.5 step 1)", () => {
  /** Solver 0 has won; what the prover and the node were asked is counted from here. */
  async function won(options: { winners: number; solvers?: number }) {
    const s = await proofSetup({ solvers: options.solvers ?? 2, winners: options.winners });
    const created = await createProofBounty(s, { winners: options.winners });
    await api(s, 0).solve({ bounty: created.bounty, solution: s.solution });
    expectWin(s, created, s.people[0]?.address as Address);
    s.spy.sends.length = 0;
    s.spy.reports.length = 0;
    return { s, created, proved: s.calls?.inputs.length ?? 0 };
  }

  /** The second call is refused as `already-won`, with nothing proved, signed or sent. */
  async function expectAlreadyWon(
    s: ProofSetup,
    proved: number,
    call: () => Promise<unknown>,
  ): Promise<void> {
    const e = await rejectsWith(call() as never, InvalidStateError);
    expect(e.reason).toBe("already-won");
    expect(e.programError).toBe("AlreadyWon");
    expect(s.calls?.inputs.length, "the prover was called").toBe(proved);
    expect(s.spy.sends, "a transaction was sent").toHaveLength(0);
    expect(types(s.spy.reports)).not.toContain("proving");
    expect(types(s.spy.reports)).not.toContain("signed");
  }

  const again =
    (s: ProofSetup, bounty: Address, who = 0) =>
    () =>
      api(s, who).solve({ bounty, solution: s.solution }, { onProgress: s.spy.progress });

  it("a: the wallet won the only slot: already-won, not bounty-full", async () => {
    const { s, created, proved } = await won({ winners: 1 });
    await expectAlreadyWon(s, proved, again(s, created.bounty));
    // Another wallet is told that the bounty is full.
    const other = await rejectsWith(again(s, created.bounty, 1)() as never, InvalidStateError);
    expect(other.reason).toBe("bounty-full");
    await s.ledger.check("nothing more was paid");
  });

  it("a: the real story, the first call ends with an unknown outcome though it landed, the second is told it won", async () => {
    const s = await proofSetup({ solvers: 2, winners: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const controller = new AbortController();
    const outcome = await (
      api(s, 0).solve(
        { bounty: created.bounty, solution: s.solution },
        {
          signal: controller.signal,
          onProgress(report) {
            s.spy.progress(report);
            if (report.type === "sent") controller.abort();
          },
        },
      ) as Promise<unknown>
    ).then(
      () => null,
      (error: unknown) => error,
    );
    expect(outcome).toBeInstanceOf(OutcomeUnknownError);
    expectWin(s, created, s.people[0]?.address as Address);
    s.spy.sends.length = 0;
    s.spy.reports.length = 0;
    await expectAlreadyWon(s, s.calls?.inputs.length ?? 0, again(s, created.bounty));
    await s.ledger.check("exactly one prize");
  });

  it("b: the wallet won, then the expiry passed: already-won, not BountyExpired", async () => {
    const { s, created, proved } = await won({ winners: 2 });
    s.world.setUnix(BigInt(EXPIRY) + 1n);
    await expectAlreadyWon(s, proved, again(s, created.bounty));
    // Another wallet, which has not won, is told that the bounty expired.
    const other = await rejectsWith(again(s, created.bounty, 1)() as never, WrongPhaseError);
    expect(other.programError).toBe("BountyExpired");
  });

  it("b: the wallet won a full bounty, then the expiry passed: already-won", async () => {
    const { s, created, proved } = await won({ winners: 1 });
    s.world.setUnix(BigInt(EXPIRY) + 1n);
    await expectAlreadyWon(s, proved, again(s, created.bounty));
  });

  it("b: the wallet won, the expiry passed and the creator refunded the unwon prize and closed: already-won", async () => {
    const { s, created, proved } = await won({ winners: 2 });
    s.world.setUnix(BigInt(EXPIRY) + 1n);
    const closed = await s.creatorClient.sudokuBounty.closeBounty({ bounty: created.bounty });
    expect(closed).toMatchObject({ closed: true });
    expect(s.world.exists(created.bounty)).toBe(false);
    await expectAlreadyWon(s, proved, again(s, created.bounty));
  });

  it("c: the wallet won and the bounty is closed: already-won; a wallet without a record: not-found", async () => {
    const { s, created, proved } = await won({ winners: 1 });
    await s.creatorClient.sudokuBounty.closeBounty({ bounty: created.bounty });
    expect(s.world.exists(created.bounty)).toBe(false);
    expect(
      s.world.exists(await recordAddress(created.bounty, s.people[0]?.address as Address)),
    ).toBe(true);
    await expectAlreadyWon(s, proved, again(s, created.bounty));
    const other = await rejectsWith(again(s, created.bounty, 1)() as never, InvalidAccountError);
    expect(other.reason).toBe("not-found");
    expect(s.calls?.inputs.length).toBe(proved);
    expect(s.spy.sends).toHaveLength(0);
  });

  it("d: a record of an earlier instance is not a win: the wallet wins the new bounty at the same address", async () => {
    const { s, created, proved } = await won({ winners: 1 });
    await s.creatorClient.sudokuBounty.closeBounty({ bounty: created.bounty });
    s.world.setUnix(BigInt(NOW) + 100n);
    const second = await createProofBounty(s, { winners: 1, untracked: true });
    expect(second.bounty).toBe(created.bounty);
    // The old record is still at the wallet's address for this bounty, and does not refuse the call.
    const result = await api(s, 0).solve({ bounty: second.bounty, solution: s.solution });
    if (result.mode !== "proof") throw new Error("expected proof mode");
    expect(result.alreadyWon).toBe(false);
    expect(result.signature).not.toBeNull();
    expect(s.calls?.inputs.length).toBe(proved + 1);
    // Now it has won this instance, and is told so.
    s.spy.sends.length = 0;
    s.spy.reports.length = 0;
    await expectAlreadyWon(s, proved + 1, again(s, second.bounty));
  });

  it("e: the instruction-level solve answers already-won, also when the bounty is full, expired or closed", async () => {
    const { s, created, proved } = await won({ winners: 1 });
    const instruction = () =>
      api(s, 0).instructions.solve({ bounty: created.bounty, solution: s.solution });
    await expectAlreadyWon(s, proved, instruction);
    s.world.setUnix(BigInt(EXPIRY) + 1n);
    await expectAlreadyWon(s, proved, instruction);
    await s.creatorClient.sudokuBounty.closeBounty({ bounty: created.bounty });
    await expectAlreadyWon(s, proved, instruction);
    const other = await rejectsWith(
      api(s, 1).instructions.solve({ bounty: created.bounty, solution: s.solution }) as never,
      InvalidAccountError,
    );
    expect(other.reason).toBe("not-found");
  });
});

describe("solve with a fee payer that is not the wallet (spec 7.2, 7.5 step 3)", () => {
  for (const kind of ASSET_KINDS) {
    it(`${kind}: the prize goes to the solver, the fee and any token account rent come from the payer, and the proof is bound to the solver`, async () => {
      const s = await proofSetup({ kind, solvers: 1, winners: 2 });
      const created = await createProofBounty(s);
      const solver = s.people[0]?.address as Address;
      const payer = s.world.relayer.address;
      expect(payer).not.toBe(solver);
      const solverBefore = s.world.lamportsOf(solver);
      const payerBefore = s.world.lamportsOf(payer);
      const result = await api(s, 0).solve({ bounty: created.bounty, solution: s.solution });
      if (result.mode !== "proof") throw new Error("expected proof mode");
      // Two signatures, the payer's first: the transaction names both.
      const sent = s.spy.versions();
      expect(sent).toHaveLength(1);
      expect(Object.keys(sent[0]?.transaction.signatures ?? {})).toEqual([payer, solver]);
      expect(sent[0]?.proof).not.toBeNull();
      // The proof was made for the solver, not for the payer.
      expect(s.calls?.seen.map((c) => c.wallet)).toEqual([solver]);
      // The solver's lamports: the record's rent, and for SOL the prize; no fee.
      const recordRent = s.world.rent(WINNER_RECORD_SIZE);
      const ata = created.vault === null ? null : ((await s.asset.ata(solver)) as Address);
      const ataRent = ata === null ? 0n : s.world.lamportsOf(ata);
      const solverGain = s.world.lamportsOf(solver) - solverBefore;
      expect(solverGain).toBe((kind === "sol" ? s.prize : 0n) - recordRent);
      // The payer paid the fee and the rent of the solver's token account, nothing else.
      expect(payerBefore - s.world.lamportsOf(payer)).toBe(result.feeLamports + ataRent);
      expect(result.feeLamports).toBeGreaterThan(0n);
      if (ata !== null) expect(s.world.tokenBalance(ata)).toBe(s.prize);
      expect(s.world.exists(await recordAddress(created.bounty, solver))).toBe(true);
      expect(s.world.exists(await recordAddress(created.bounty, payer))).toBe(false);
      expectWin(s, created, solver);
      // The ledger tracks the solver, not the payer; the solver's own side is exact.
      expect(result.alreadyWon).toBe(false);
    });
  }
});
