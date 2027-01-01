// The PDAs of spec 5.1, derived here with an independent routine (SHA-256 and an
// Ed25519 point check written in tests/support/encoding.ts) and compared with the
// generated finders and with what the program really creates.

import { describe, expect, test } from "vitest";
import {
  findBountyPda,
  findSubmissionPda,
  findWinnerRecordPda,
  findProofUploadPda,
  SUDOKU_BOUNTY_PROGRAM_ADDRESS,
  fetchBounty,
  fetchSubmission,
} from "../src/generated/index.ts";
import type { Address } from "@solana/kit";
import {
  b58decode,
  b58encode,
  concat,
  commitmentOf,
  findPda,
  isOnCurve,
  u64le,
  utf8,
} from "./support/encoding.ts";
import { createWorld, givensOf, NOW, setClock, solvedBoard } from "./support/world.ts";

const CREATOR = b58encode(Uint8Array.from({ length: 32 }, (_, i) => i + 1));
const SOLVER = b58encode(Uint8Array.from({ length: 32 }, (_, i) => 200 - i));
const BOUNTY = b58encode(Uint8Array.from({ length: 32 }, (_, i) => (i * 7) & 0xff));

// Above 2**53, so a lossy number conversion shows.
const BIG_ID = 0x0123_4567_89ab_cdefn;
const IDS = [0n, 1n, 255n, 256n, 2n ** 53n, 2n ** 53n + 1n, BIG_ID, 2n ** 64n - 1n];

describe("the independent derivation", () => {
  test("known points: the Ed25519 base point and the zero point are on the curve", () => {
    // RFC 8032: the base point encodes as 0x58 followed by 31 bytes of 0x66.
    const generator = new Uint8Array(32);
    generator[0] = 0x58;
    generator.fill(0x66, 1);
    expect(isOnCurve(generator)).toBe(true);
    // y = 0 is a point of order 4.
    expect(isOnCurve(new Uint8Array(32))).toBe(true);
    // y at or above the field prime is not a canonical encoding.
    expect(isOnCurve(Uint8Array.from({ length: 32 }, () => 0xff))).toBe(false);
  });

  test("base58 round-trips, including leading zero bytes", () => {
    for (const bytes of [
      new Uint8Array(32),
      Uint8Array.of(0, 0, 1, 2, 3),
      Uint8Array.from({ length: 32 }, () => 0xff),
    ]) {
      expect(Array.from(b58decode(b58encode(bytes)))).toEqual(Array.from(bytes));
    }
    expect(b58encode(new Uint8Array(32))).toBe("11111111111111111111111111111111");
  });
});

describe("Bounty PDA, seeds [\"bounty\", creator, id as u64 little-endian]", () => {
  for (const id of IDS) {
    test(`id ${id}`, async () => {
      const expected = findPda(SUDOKU_BOUNTY_PROGRAM_ADDRESS, [
        utf8("bounty"),
        b58decode(CREATOR),
        u64le(id),
      ]);
      const [address, bump] = await findBountyPda({
        creator: CREATOR as Address,
        id,
      });
      expect(address).toBe(expected.address);
      expect(bump).toBe(expected.bump);
    });
  }

  test("the id is part of the seeds: neighbouring ids give distinct addresses", async () => {
    const seen = new Set<string>();
    for (const id of [2n ** 53n, 2n ** 53n + 1n, 2n ** 53n + 2n]) {
      const [address] = await findBountyPda({ creator: CREATOR as Address, id });
      seen.add(address);
    }
    expect(seen.size).toBe(3);
  });

  test("a number id above 2**53 is not accepted silently as another id", async () => {
    // 2**53 + 1 is not representable as a number: Number(2n**53n + 1n) is 2**53.
    // The finder takes number | bigint; the bigint must be used for such ids.
    const viaBigint = await findBountyPda({ creator: CREATOR as Address, id: 2n ** 53n + 1n });
    const viaNumber = await findBountyPda({ creator: CREATOR as Address, id: Number(2n ** 53n + 1n) });
    expect(viaBigint[0]).not.toBe(viaNumber[0]);
  });
});

describe("Submission PDA, seeds [\"submission\", bounty, solver]", () => {
  test("matches the independent derivation, and swapping bounty and solver changes it", async () => {
    const expected = findPda(SUDOKU_BOUNTY_PROGRAM_ADDRESS, [
      utf8("submission"),
      b58decode(BOUNTY),
      b58decode(SOLVER),
    ]);
    const [address, bump] = await findSubmissionPda({
      bounty: BOUNTY as Address,
      solver: SOLVER as Address,
    });
    expect(address).toBe(expected.address);
    expect(bump).toBe(expected.bump);
    const [swapped] = await findSubmissionPda({
      bounty: SOLVER as Address,
      solver: BOUNTY as Address,
    });
    expect(swapped).not.toBe(address);
  });

  test("another program id gives another address", async () => {
    const other = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" as Address;
    const expected = findPda(other, [
      utf8("submission"),
      b58decode(BOUNTY),
      b58decode(SOLVER),
    ]);
    const [address] = await findSubmissionPda(
      { bounty: BOUNTY as Address, solver: SOLVER as Address },
      { programAddress: other },
    );
    expect(address).toBe(expected.address);
  });
});

describe("WinnerRecord PDA, seeds [\"winner\", bounty, solver]", () => {
  test("matches the independent derivation; the order of the keys and the prefix matter", async () => {
    const expected = findPda(SUDOKU_BOUNTY_PROGRAM_ADDRESS, [
      utf8("winner"),
      b58decode(BOUNTY),
      b58decode(SOLVER),
    ]);
    const [address, bump] = await findWinnerRecordPda({
      bounty: BOUNTY as Address,
      solver: SOLVER as Address,
    });
    expect(address).toBe(expected.address);
    expect(bump).toBe(expected.bump);
    const [swapped] = await findWinnerRecordPda({
      bounty: SOLVER as Address,
      solver: BOUNTY as Address,
    });
    expect(swapped).not.toBe(address);
    const [submission] = await findSubmissionPda({
      bounty: BOUNTY as Address,
      solver: SOLVER as Address,
    });
    expect(submission).not.toBe(address);
  });

  test("another program id gives another address", async () => {
    const other = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" as Address;
    const expected = findPda(other, [utf8("winner"), b58decode(BOUNTY), b58decode(SOLVER)]);
    const [address] = await findWinnerRecordPda(
      { bounty: BOUNTY as Address, solver: SOLVER as Address },
      { programAddress: other },
    );
    expect(address).toBe(expected.address);
  });
});

describe("ProofUpload PDA, seeds [\"proof\", bounty, solver]", () => {
  test("matches the independent derivation; the order of the keys and the prefix matter", async () => {
    const expected = findPda(SUDOKU_BOUNTY_PROGRAM_ADDRESS, [
      utf8("proof"),
      b58decode(BOUNTY),
      b58decode(SOLVER),
    ]);
    const [address, bump] = await findProofUploadPda({
      bounty: BOUNTY as Address,
      solver: SOLVER as Address,
    });
    expect(address).toBe(expected.address);
    expect(bump).toBe(expected.bump);
    const [swapped] = await findProofUploadPda({
      bounty: SOLVER as Address,
      solver: BOUNTY as Address,
    });
    expect(swapped).not.toBe(address);
    const [record] = await findWinnerRecordPda({
      bounty: BOUNTY as Address,
      solver: SOLVER as Address,
    });
    const [submission] = await findSubmissionPda({
      bounty: BOUNTY as Address,
      solver: SOLVER as Address,
    });
    expect(record).not.toBe(address);
    expect(submission).not.toBe(address);
  });

  test("another program id gives another address", async () => {
    const other = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" as Address;
    const expected = findPda(other, [utf8("proof"), b58decode(BOUNTY), b58decode(SOLVER)]);
    const [address] = await findProofUploadPda(
      { bounty: BOUNTY as Address, solver: SOLVER as Address },
      { programAddress: other },
    );
    expect(address).toBe(expected.address);
  });
});

describe("the program creates its accounts at the independently derived addresses", () => {
  test("Bounty at (creator, id above 2**53) and Submission at (bounty, solver), with the canonical bumps", async () => {
    const world = await createWorld();
    const creator = await world.actor();
    const solver = await world.actor();
    const bounty = findPda(PROGRAM, [
      utf8("bounty"),
      b58decode(creator.address),
      u64le(BIG_ID),
    ]);
    const solution = solvedBoard(2);
    const createIx = world.client.sudokuBounty.instructions.createBountySol({
      creator,
      bounty: bounty.address as Address,
      id: BIG_ID,
      boxSide: 2,
      maxWinners: 1,
      mode: 0,
      scheme: 0,
      prizePerWinner: 1_000_000n,
      commitDeadline: NOW + 1_000n,
      revealDeadline: NOW + 100_000n,
      cells: givensOf(2),
    });
    await world.send(createIx);
    const stored = await fetchBounty(world.client.rpc, bounty.address as Address);
    expect(stored.address).toBe(bounty.address);
    expect(stored.data.bump).toBe(bounty.bump);
    expect(stored.data.id).toBe(BIG_ID);
    expect(stored.data.creator).toBe(creator.address);

    const submission = findPda(PROGRAM, [
      utf8("submission"),
      b58decode(bounty.address),
      b58decode(solver.address),
    ]);
    setClock(world.svm, 1_000n, NOW);
    await world.send(
      world.client.sudokuBounty.instructions.commit({
        solver,
        bounty: bounty.address as Address,
        submission: submission.address as Address,
        commitment: commitmentOf(bounty.address, solver.address, solution),
      }),
    );
    const sub = await fetchSubmission(world.client.rpc, submission.address as Address);
    expect(sub.data.bump).toBe(submission.bump);
    expect(sub.data.bounty).toBe(bounty.address);
    expect(sub.data.solver).toBe(solver.address);
    expect(concat(new Uint8Array(sub.data.commitment))).toEqual(
      commitmentOf(bounty.address, solver.address, solution),
    );
  });
});

const PROGRAM = SUDOKU_BOUNTY_PROGRAM_ADDRESS as string;
