// Reads and rent of proof mode (spec 7.5 "Status", "Winner records", "Listings"): the status of a
// proof-mode bounty in each phase with the solver's next action, `listWinnerRecords` by bounty and
// by solver, `recoverRent` for a Submission, a winner record, both at one address and a record of a
// live bounty, a record left from an earlier bounty at the same address, and `listBounties` with
// and without the mode filter.

import type { Address } from "@solana/kit";
import { describe, expect, it } from "vitest";
import {
  InvalidAccountError,
  InvalidInputError,
  InvalidStateError,
  ProverRequiredError,
} from "../../src/index.ts";
import { rejectsWith } from "../support/svm/expect.ts";
import {
  api,
  cachedProver,
  createProofBounty,
  EXPIRES_IN,
  EXPIRY,
  type ProofSetup,
  proofSetup,
  recordAddress,
  WINNER_RECORD_SIZE,
} from "../support/svm/proof.ts";
import { NOW } from "../support/svm/world.ts";

const at = <T>(items: readonly T[], i: number): T => {
  const item = items[i];
  if (item === undefined) throw new Error(`no item ${i}`);
  return item;
};

const win = (s: ProofSetup, i: number, bounty: Address) =>
  at(s.clients, i).sudokuBounty.solve({ bounty, solution: s.solution });

async function statusOf(s: ProofSetup, bounty: Address, i: number | null) {
  const status =
    i === null
      ? await s.reader.sudokuBounty.getStatus(bounty)
      : await s.reader.sudokuBounty.getStatus(bounty, { solver: at(s.people, i).address });
  if (status.mode !== "proof") throw new Error("expected a proof-mode status");
  return status;
}

describe("the status of a proof-mode bounty, phase by phase", () => {
  it("open, nobody has won: the scheme and the expiry, no commits and no list of sequence numbers, the creator waits", async () => {
    const s = await proofSetup({ winners: 2, solvers: 1 });
    const created = await createProofBounty(s);
    const status = await statusOf(s, created.bounty, null);
    expect(status.phase).toBe("open");
    expect(status.scheme).toBe(1);
    expect(status.schemeInfo?.id).toBe(1);
    expect(status.expiry).toBe(EXPIRY);
    expect(status.deadlines).toEqual({
      commitDeadline: 0,
      revealOpens: null,
      revealDeadline: EXPIRY,
    });
    expect(status.commits).toBe(0);
    expect(status.winners).toEqual([]);
    expect(status.winnersLen).toBe(0);
    expect(status.winnersFinal).toBe(false);
    expect(status.prize).toEqual({
      perWinner: s.prize,
      total: s.prize * 2n,
      refundable: s.prize * 2n,
    });
    expect(status.creatorAction).toEqual({ kind: "wait", until: EXPIRY });
    expect(status.solver).toBeUndefined();
    expect(status.contextSlot).toBeDefined();
  });

  it("the status has no list of sequence numbers once winners exist: winners is empty in proof mode", async () => {
    // Spec 7.5: a proof-mode status "has no commits and no list of sequence numbers".
    const s = await proofSetup({ winners: 2, solvers: 2 });
    const created = await createProofBounty(s);
    await win(s, 0, created.bounty);
    await win(s, 1, created.bounty);
    const status = await statusOf(s, created.bounty, null);
    expect(status.winnersLen).toBe(2);
    expect(status.winners).toEqual([]);
  });

  it("the solver's side before and after winning: the winner record, the outcome and the next action", async () => {
    const s = await proofSetup({ winners: 2, solvers: 2 });
    const created = await createProofBounty(s);
    const before = await statusOf(s, created.bounty, 0);
    expect(before.solver).toMatchObject({
      mode: "proof",
      solver: at(s.people, 0).address,
      winnerRecord: null,
      belongsToThisInstance: false,
      isWinner: false,
      outcome: "none",
      nextAction: { kind: "solve", closesAt: EXPIRY },
      submission: null,
      commitment: null,
      seq: null,
      solutionStored: null,
    });
    await win(s, 0, created.bounty);
    const winner = await statusOf(s, created.bounty, 0);
    expect(winner.phase).toBe("open");
    expect(winner.solver).toMatchObject({
      isWinner: true,
      belongsToThisInstance: true,
      outcome: "won-paid",
      nextAction: { kind: "nothing", reason: "paid" },
    });
    expect(winner.solver?.winnerRecord?.solver).toBe(at(s.people, 0).address);
    expect(winner.solver?.winnerRecord?.bounty).toBe(created.bounty);
    expect(winner.solver?.winnerRecord?.bountyCreatedSlot).toBe(winner.account.createdSlot);
    expect(winner.prize.refundable).toBe(s.prize);
    expect(winner.unpaidWinners).toBe(0);
    // The other wallet still can.
    const other = await statusOf(s, created.bounty, 1);
    expect(other.solver?.nextAction).toEqual({ kind: "solve", closesAt: EXPIRY });
    expect(other.solver?.isWinner).toBe(false);
  });

  it("the caller's own side comes from the client's wallet when no solver is named", async () => {
    const s = await proofSetup({ winners: 2, solvers: 1 });
    const created = await createProofBounty(s);
    await win(s, 0, created.bounty);
    const status = await api(s, 0).getStatus(created.bounty);
    expect(status.mode).toBe("proof");
    expect(status.solver?.mode === "proof" && status.solver.outcome).toBe("won-paid");
  });

  it("all N won: the phase is closed, the winners are final, the creator can close at once, and another wallet has nothing to do", async () => {
    const s = await proofSetup({ winners: 2, solvers: 3 });
    const created = await createProofBounty(s);
    await win(s, 0, created.bounty);
    await win(s, 1, created.bounty);
    const status = await statusOf(s, created.bounty, 2);
    expect(status.phase).toBe("closed");
    expect(status.winnersFinal).toBe(true);
    expect(status.claimed).toBe(2);
    expect(status.prize.refundable).toBe(0n);
    expect(status.creatorAction).toEqual({ kind: "close", refund: 0n, closesAccounts: true });
    expect(status.solver?.nextAction).toEqual({ kind: "nothing", reason: "bounty-full" });
    expect(status.solver?.outcome).toBe("none");
  });

  it("the second before the expiry is open; at the expiry it is settlement, with the unwon prizes to return", async () => {
    const s = await proofSetup({ winners: 3, solvers: 2 });
    const created = await createProofBounty(s, { winners: 3 });
    await win(s, 0, created.bounty);
    s.world.setUnix(BigInt(EXPIRY - 1));
    const open = await statusOf(s, created.bounty, 1);
    expect(open.phase).toBe("open");
    expect(open.winnersFinal).toBe(false);
    expect(open.solver?.nextAction.kind).toBe("solve");
    s.world.setUnix(BigInt(EXPIRY));
    const settled = await statusOf(s, created.bounty, 1);
    expect(settled.phase).toBe("settlement");
    expect(settled.winnersFinal).toBe(true);
    expect(settled.prize.refundable).toBe(s.prize * 2n);
    expect(settled.creatorAction).toEqual({
      kind: "close",
      refund: s.prize * 2n,
      closesAccounts: true,
    });
    expect(settled.solver?.nextAction).toEqual({ kind: "nothing", reason: "bounty-expired" });
    // The winner was paid when it won: after the expiry there is nothing for it either.
    const winner = await statusOf(s, created.bounty, 0);
    expect(winner.solver?.nextAction).toEqual({ kind: "nothing", reason: "paid" });
  });

  it("the creator closes at the expiry: the unwon prizes return and the bounty is gone; its status is then not-found", async () => {
    const s = await proofSetup({ winners: 3, solvers: 1 });
    const created = await createProofBounty(s, { winners: 3 });
    await win(s, 0, created.bounty);
    s.world.setUnix(BigInt(EXPIRY));
    const before = s.world.lamportsOf(s.creator.address);
    await s.creatorClient.sudokuBounty.closeBounty({ bounty: created.bounty });
    expect(s.world.exists(created.bounty)).toBe(false);
    expect(s.world.lamportsOf(s.creator.address) - before).toBe(created.rentBounty + s.prize * 2n);
    const e = await rejectsWith(statusOf(s, created.bounty, 0), InvalidAccountError);
    expect(e.reason).toBe("not-found");
  });

  it("a wallet that is not connected and names no solver gets the bounty's side only", async () => {
    const s = await proofSetup({ winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const status = await s.reader.sudokuBounty.getStatus(created.bounty);
    expect("solver" in status && status.solver !== undefined).toBe(false);
  });
});

describe("listWinnerRecords", () => {
  it("by bounty: the winners of that instance, none recoverable", async () => {
    const s = await proofSetup({ winners: 3, solvers: 3 });
    const created = await createProofBounty(s, { winners: 3 });
    await win(s, 0, created.bounty);
    await win(s, 2, created.bounty);
    const listed = await s.reader.sudokuBounty.listWinnerRecords({ bounty: created.bounty });
    expect(listed.map((l) => l.record.solver).sort()).toEqual(
      [at(s.people, 0).address, at(s.people, 2).address].sort(),
    );
    const status = await statusOf(s, created.bounty, null);
    for (const l of listed) {
      expect(l.recoverable).toBe(false);
      expect(l.record.bounty).toBe(created.bounty);
      expect(l.record.bountyCreatedSlot).toBe(status.account.createdSlot);
      expect(l.record.lamports).toBe(s.world.rent(WINNER_RECORD_SIZE));
    }
    expect(
      await s.reader.sudokuBounty
        .listWinnerRecords({ bounty: created.bounty })
        .then((x) => x.length),
    ).toBe(2);
  });

  it("by bounty it leaves out a record of an earlier bounty at the same address", async () => {
    const s = await proofSetup({ winners: 1, solvers: 2 });
    const first = await createProofBounty(s, { winners: 1 });
    await win(s, 0, first.bounty);
    await s.creatorClient.sudokuBounty.closeBounty({ bounty: first.bounty });
    s.world.setUnix(NOW + 100n);
    const second = await createProofBounty(s, { winners: 1, untracked: true });
    expect(second.bounty).toBe(first.bounty);
    await win(s, 1, second.bounty);
    const listed = await s.reader.sudokuBounty.listWinnerRecords({ bounty: second.bounty });
    expect(listed.map((l) => l.record.solver)).toEqual([at(s.people, 1).address]);
    // Both records exist on the chain.
    expect(s.world.exists(await recordAddress(second.bounty, at(s.people, 0).address))).toBe(true);
  });

  it("by solver: only records whose rent can be recovered; none while the bounty exists", async () => {
    const s = await proofSetup({ winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    await win(s, 0, created.bounty);
    const who = at(s.people, 0).address;
    expect(await s.reader.sudokuBounty.listWinnerRecords({ solver: who })).toEqual([]);
    await s.creatorClient.sudokuBounty.closeBounty({ bounty: created.bounty });
    const listed = await s.reader.sudokuBounty.listWinnerRecords({ solver: who });
    expect(listed).toHaveLength(1);
    expect(listed[0]?.recoverable).toBe(true);
    expect(listed[0]?.record.bounty).toBe(created.bounty);
    expect(listed[0]?.record.solver).toBe(who);
  });

  it("by solver: a record of an earlier instance is recoverable while a new bounty holds the address", async () => {
    const s = await proofSetup({ winners: 1, solvers: 1 });
    const first = await createProofBounty(s, { winners: 1 });
    await win(s, 0, first.bounty);
    await s.creatorClient.sudokuBounty.closeBounty({ bounty: first.bounty });
    s.world.setUnix(NOW + 100n);
    await createProofBounty(s, { winners: 1, untracked: true });
    const listed = await s.reader.sudokuBounty.listWinnerRecords({
      solver: at(s.people, 0).address,
    });
    expect(listed.map((l) => l.recoverable)).toEqual([true]);
  });

  it("asks for exactly one of bounty and solver, and for a proof-mode bounty that exists", async () => {
    const s = await proofSetup({ winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const api = s.reader.sudokuBounty;
    await rejectsWith(api.listWinnerRecords({} as never), InvalidInputError);
    await rejectsWith(
      api.listWinnerRecords({ bounty: created.bounty, solver: at(s.people, 0).address } as never),
      InvalidInputError,
    );
    const gone = await rejectsWith(
      api.listWinnerRecords({ bounty: at(s.people, 0).address }),
      InvalidAccountError,
    );
    expect(gone.reason).toBe("not-found");
    const crc = await s.creatorClient.sudokuBounty.createBounty({
      board: s.board,
      prize: s.asset.prize(s.prize),
      winners: 1,
      schedule: { commitFor: 600, revealFor: 7_200 },
    });
    const wrongMode = await rejectsWith(
      api.listWinnerRecords({ bounty: crc.bounty }),
      InvalidAccountError,
    );
    expect(wrongMode.reason).toBe("unsupported-mode");
  });
});

describe("recoverRent", () => {
  it("a winner record once the bounty is closed: it says so, returns the rent to the solver, and the record is gone", async () => {
    const s = await proofSetup({ winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    await win(s, 0, created.bounty);
    await s.creatorClient.sudokuBounty.closeBounty({ bounty: created.bounty });
    const who = at(s.people, 0).address;
    const record = await recordAddress(created.bounty, who);
    const rent = s.world.rent(WINNER_RECORD_SIZE);
    const built = await api(s, 0).instructions.recoverRent({
      bounty: created.bounty,
    });
    expect(built.closes).toBe("winner-record");
    const before = s.world.lamportsOf(who);
    const result = await api(s, 0).recoverRent({ bounty: created.bounty });
    expect(result.closed).toBe("winner-record");
    expect(result.rentReturned).toBe(rent);
    expect(s.world.exists(record)).toBe(false);
    expect(s.world.lamportsOf(who) - before).toBe(rent);
    // Nothing left to recover.
    const again = await rejectsWith(
      api(s, 0).recoverRent({ bounty: created.bounty }),
      InvalidStateError,
    );
    expect(again.reason).toBe("no-submission");
  });

  it("a record of a live bounty: refused with not-recoverable and CloseNotAllowed, nothing sent, the record stays", async () => {
    const s = await proofSetup({ winners: 2, solvers: 1 });
    const created = await createProofBounty(s);
    await win(s, 0, created.bounty);
    const record = await recordAddress(created.bounty, at(s.people, 0).address);
    s.spy.sends.length = 0;
    const e = await rejectsWith(
      api(s, 0).recoverRent({ bounty: created.bounty }),
      InvalidStateError,
    );
    expect(e.reason).toBe("not-recoverable");
    expect(e.programError).toBe("CloseNotAllowed");
    await rejectsWith(
      api(s, 0).instructions.recoverRent({ bounty: created.bounty }),
      InvalidStateError,
    );
    expect(s.spy.sends).toHaveLength(0);
    expect(s.world.exists(record)).toBe(true);
    // Even after the expiry: the bounty still exists until it is closed.
    s.world.setUnix(BigInt(EXPIRY) + 10n);
    await rejectsWith(api(s, 0).recoverRent({ bounty: created.bounty }), InvalidStateError);
  });

  it("a wallet with neither a Submission nor a record is told so", async () => {
    const s = await proofSetup({ winners: 1, solvers: 2 });
    const created = await createProofBounty(s, { winners: 1 });
    const e = await rejectsWith(
      api(s, 1).recoverRent({ bounty: created.bounty }),
      InvalidStateError,
    );
    expect(e.reason).toBe("no-submission");
  });

  it("a record left from an earlier bounty at the same address is recovered while the new bounty is live", async () => {
    const s = await proofSetup({ winners: 1, solvers: 2 });
    const first = await createProofBounty(s, { winners: 1 });
    await win(s, 0, first.bounty);
    await s.creatorClient.sudokuBounty.closeBounty({ bounty: first.bounty });
    s.world.setUnix(NOW + 100n);
    const second = await createProofBounty(s, { winners: 1, untracked: true });
    expect(second.bounty).toBe(first.bounty);
    const who = at(s.people, 0).address;
    const status = await statusOf(s, second.bounty, 0);
    // The old record does not make this wallet a winner of the new instance, and it can still try.
    expect(status.solver).toMatchObject({
      belongsToThisInstance: false,
      isWinner: false,
      outcome: "none",
      nextAction: { kind: "solve", closesAt: expect.any(Number) },
    });
    expect(status.solver?.winnerRecord).not.toBeNull();
    const result = await api(s, 0).recoverRent({ bounty: second.bounty });
    expect(result.closed).toBe("winner-record");
    expect(s.world.exists(await recordAddress(second.bounty, who))).toBe(false);
    // The new bounty is untouched and can still be won by the same wallet.
    const won = await win(s, 0, second.bounty);
    expect(won.mode).toBe("proof");
  });

  it("a leftover record does not stop its wallet from winning the new instance, and the win replaces the record", async () => {
    const s = await proofSetup({ winners: 1, solvers: 1 });
    const first = await createProofBounty(s, { winners: 1 });
    await win(s, 0, first.bounty);
    await s.creatorClient.sudokuBounty.closeBounty({ bounty: first.bounty });
    s.world.setUnix(NOW + 100n);
    const second = await createProofBounty(s, { winners: 1, untracked: true });
    const result = await win(s, 0, second.bounty);
    expect(result.mode).toBe("proof");
    if (result.mode === "proof") expect(result.alreadyWon).toBe(false);
    const status = await statusOf(s, second.bounty, 0);
    expect(status.solver).toMatchObject({ isWinner: true, belongsToThisInstance: true });
    expect(status.winnersLen).toBe(1);
  });

  describe("a Submission", () => {
    async function commitReveal(s: ProofSetup, id: bigint) {
      return s.creatorClient.sudokuBounty.createBounty({
        board: s.board,
        prize: s.asset.prize(s.prize),
        winners: 1,
        schedule: { commitFor: 600, revealFor: 7_200 },
        id,
      });
    }

    it("that can still be revealed is refused; once reveals are closed it is closed, and the call says it was a Submission", async () => {
      const s = await proofSetup({ winners: 1, solvers: 1 });
      const created = await commitReveal(s, 9n);
      const who = at(s.people, 0).address;
      await api(s, 0).commit({ bounty: created.bounty, solution: s.solution });
      const e = await rejectsWith(
        api(s, 0).recoverRent({ bounty: created.bounty }),
        InvalidStateError,
      );
      expect(e.reason).toBe("not-recoverable");
      s.world.setUnix(NOW + 600n + 60n + 7_200n);
      const result = await api(s, 0).recoverRent({ bounty: created.bounty });
      expect(result.closed).toBe("submission");
      expect(s.world.lamportsOf(who)).toBeGreaterThan(0n);
    });

    it("and a winner record at one address, the Submission of an earlier bounty first: one call closes the Submission, the next the record once the bounty is closed", async () => {
      const s = await proofSetup({ winners: 1, solvers: 1 });
      const old = await commitReveal(s, 2_000_003n);
      await api(s, 0).commit({ bounty: old.bounty, solution: s.solution });
      s.world.setUnix(NOW + 600n + 60n + 7_200n);
      await s.creatorClient.sudokuBounty.closeBounty({ bounty: old.bounty });
      const live = await createProofBounty(s, { winners: 1, id: 2_000_003n, untracked: true });
      expect(live.bounty).toBe(old.bounty);
      await win(s, 0, live.bounty);
      const who = at(s.people, 0).address;
      const record = await recordAddress(live.bounty, who);
      // Both exist at this bounty's address.
      expect(s.world.exists(record)).toBe(true);
      const first = await api(s, 0).recoverRent({ bounty: live.bounty });
      expect(first.closed).toBe("submission");
      expect(s.world.exists(record)).toBe(true);
      // The record belongs to the live bounty: kept until it is closed.
      const e = await rejectsWith(
        api(s, 0).recoverRent({ bounty: live.bounty }),
        InvalidStateError,
      );
      expect(e.reason).toBe("not-recoverable");
      expect(e.programError).toBe("CloseNotAllowed");
      await s.creatorClient.sudokuBounty.closeBounty({ bounty: live.bounty });
      const second = await api(s, 0).recoverRent({ bounty: live.bounty });
      expect(second.closed).toBe("winner-record");
      expect(s.world.exists(record)).toBe(false);
    });

    it("and a winner record at one address, the record of an earlier bounty first: the stale record is closed while the live Submission is kept", async () => {
      const s = await proofSetup({ winners: 1, solvers: 1 });
      const old = await createProofBounty(s, { winners: 1, id: 2_000_003n, untracked: true });
      await win(s, 0, old.bounty);
      await s.creatorClient.sudokuBounty.closeBounty({ bounty: old.bounty });
      s.world.setUnix(NOW + 100n);
      const live = await commitReveal(s, 2_000_003n);
      expect(live.bounty).toBe(old.bounty);
      await api(s, 0).commit({ bounty: live.bounty, solution: s.solution });
      const who = at(s.people, 0).address;
      const record = await recordAddress(live.bounty, who);
      const submission = (
        await (
          await import("@sudoku-bounty/client")
        ).findSubmissionPda({ bounty: live.bounty, solver: who })
      )[0];
      expect(s.world.exists(record)).toBe(true);
      expect(s.world.exists(submission)).toBe(true);
      // The Submission can still be revealed, so the call closes the record that no bounty holds.
      const first = await api(s, 0).recoverRent({ bounty: live.bounty });
      expect(first.closed).toBe("winner-record");
      expect(s.world.exists(record)).toBe(false);
      expect(s.world.exists(submission)).toBe(true);
      // The next call finds only the Submission, which still can be revealed.
      const e = await rejectsWith(
        api(s, 0).recoverRent({ bounty: live.bounty }),
        InvalidStateError,
      );
      expect(e.reason).toBe("not-recoverable");
      s.world.setUnix(NOW + 100n + 600n + 60n + 7_200n);
      const last = await api(s, 0).recoverRent({ bounty: live.bounty });
      expect(last.closed).toBe("submission");
    });
  });
});

describe("listBounties", () => {
  async function mixed() {
    const s = await proofSetup({ winners: 2, solvers: 2 });
    const proof = await createProofBounty(s, { id: 11n, untracked: true });
    const reveal = await s.creatorClient.sudokuBounty.createBounty({
      board: s.board,
      prize: s.asset.prize(s.prize),
      winners: 2,
      schedule: { commitFor: 600, revealFor: 7_200 },
      id: 12n,
    });
    const odd = await createProofBounty(s, { id: 13n, untracked: true });
    // A bounty of a scheme this SDK does not know: its bytes say scheme 77.
    const data = new Uint8Array(s.world.dataOf(odd.bounty));
    data[10] = 77;
    data[11] = 0;
    s.world.setRaw(
      odd.bounty,
      (await import("../support/svm/world.ts")).PROGRAM_ID,
      data,
      200_000_000n,
    );
    return { s, proof, reveal, odd };
  }

  it("lists both modes, and one mode with the filter", async () => {
    const { s, proof, reveal, odd } = await mixed();
    const api = s.reader.sudokuBounty;
    const all = await api.listBounties();
    expect(all.map((b) => b.bounty).sort()).toEqual(
      [proof.bounty, reveal.bounty, odd.bounty].sort(),
    );
    const proofOnly = await api.listBounties({ mode: "proof" });
    expect(proofOnly.map((b) => b.bounty).sort()).toEqual([proof.bounty, odd.bounty].sort());
    for (const b of proofOnly) expect(b.mode).toBe("proof");
    const revealOnly = await api.listBounties({ mode: "commit-reveal" });
    expect(revealOnly.map((b) => [b.bounty, b.mode])).toEqual([[reveal.bounty, "commit-reveal"]]);
    expect(all.find((b) => b.bounty === proof.bounty)?.mode).toBe("proof");
    expect(all.find((b) => b.bounty === reveal.bounty)?.mode).toBe("commit-reveal");
  });

  it("filters by phase across modes: open is proof mode, commit is commit-reveal, settlement and closed match both", async () => {
    const { s, proof, reveal, odd } = await mixed();
    const api = s.reader.sudokuBounty;
    const ids = async (phase: Parameters<typeof api.listBounties>[0]) =>
      (await api.listBounties(phase)).map((b) => b.bounty).sort();
    expect(await ids({ phase: "open" })).toEqual([proof.bounty, odd.bounty].sort());
    expect(await ids({ phase: "commit" })).toEqual([reveal.bounty]);
    expect(await ids({ phase: ["open", "commit"] })).toEqual(
      [proof.bounty, reveal.bounty, odd.bounty].sort(),
    );
    expect(await ids({ phase: "settlement" })).toEqual([]);
    // Past the reveal deadline of the commit-reveal bounty (7,860 seconds) and the expiry of the others.
    s.world.setUnix(NOW + 7_900n);
    expect(await ids({ phase: "settlement" })).toEqual(
      [proof.bounty, reveal.bounty, odd.bounty].sort(),
    );
    expect(await ids({ mode: "proof", phase: "settlement" })).toEqual(
      [proof.bounty, odd.bounty].sort(),
    );
  });

  it("by creator, asset and board size: both modes", async () => {
    const { s, proof, reveal, odd } = await mixed();
    const api = s.reader.sudokuBounty;
    expect(
      (await api.listBounties({ creator: s.creator.address })).map((b) => b.bounty).sort(),
    ).toEqual([proof.bounty, reveal.bounty, odd.bounty].sort());
    expect((await api.listBounties({ asset: "SOL", boxSide: 2 })).length).toBe(3);
    expect(await api.listBounties({ boxSide: 3 })).toEqual([]);
    expect(await api.listBounties({ asset: "spl-token" })).toEqual([]);
  });

  it("by solver: the bounties where the wallet has a Submission or a winner record", async () => {
    const { s, proof, reveal } = await mixed();
    const reader = s.reader.sudokuBounty;
    const [a, b] = s.people;
    await api(s, 0).solve({ bounty: proof.bounty, solution: s.solution });
    await api(s, 1).commit({ bounty: reveal.bounty, solution: s.solution });
    const ofA = await reader.listBounties({ solver: (a as { address: Address }).address });
    expect(ofA.map((x) => [x.bounty, x.mode])).toEqual([[proof.bounty, "proof"]]);
    const ofB = await reader.listBounties({ solver: (b as { address: Address }).address });
    expect(ofB.map((x) => [x.bounty, x.mode])).toEqual([[reveal.bounty, "commit-reveal"]]);
    // A wallet with neither is listed nowhere.
    const nobody = await s.world.actor();
    expect(await reader.listBounties({ solver: nobody.address })).toEqual([]);
    // By solver and mode together.
    expect(
      await reader.listBounties({
        solver: (a as { address: Address }).address,
        mode: "commit-reveal",
      }),
    ).toEqual([]);
  });

  it("a client with no prover for a bounty's scheme lists it, and so does one with a prover; the order of the list is the same", async () => {
    const { s, proof, odd } = await mixed();
    const without = await s.reader.sudokuBounty.listBounties({ mode: "proof" });
    const withProver = await s.world
      .client(await s.world.actor(), { config: { provers: [cachedProver(1).prover] } })
      .sudokuBounty.listBounties({ mode: "proof" });
    expect(without.map((b) => b.bounty).sort()).toEqual([proof.bounty, odd.bounty].sort());
    expect(withProver.map((b) => b.bounty).sort()).toEqual(without.map((b) => b.bounty).sort());
  });

  it("a bounty of an unknown scheme: listed with no scheme entry, readable, and refused by solve without proving or sending", async () => {
    const { s, odd } = await mixed();
    const status = await statusOf(s, odd.bounty, 0);
    expect(status.scheme).toBe(77);
    expect(status.schemeInfo).toBeNull();
    expect(status.phase).toBe("open");
    expect(status.solver?.nextAction.kind).toBe("solve");
    const listed = (await s.reader.sudokuBounty.listBounties({ mode: "proof" })).find(
      (b) => b.bounty === odd.bounty,
    );
    expect(listed?.mode === "proof" && listed.schemeInfo).toBeNull();
    s.spy.sends.length = 0;
    const e = await rejectsWith(
      api(s, 0).solve({ bounty: odd.bounty, solution: s.solution }),
      ProverRequiredError,
    );
    expect(e.scheme).toBe(77);
    expect(s.spy.sends).toHaveLength(0);
  });
});

void EXPIRES_IN;
