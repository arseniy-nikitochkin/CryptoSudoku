// The bytes and the account lists of the seventeen instructions, against spec 5.3
// built by hand: a one-byte discriminator, arguments in fixed little-endian
// layout, a u32 length prefix before each byte argument, and the account order,
// signer and writable flags of the tables.

import {
  AccountRole,
  createNoopSigner,
  generateKeyPairSigner,
  isSignerRole,
  isWritableRole,
  type Address,
  type Instruction,
} from "@solana/kit";
import { describe, expect, test } from "vitest";
import {
  getClaimSolInstruction,
  getClaimTokenInstruction,
  getCloseBountySolInstruction,
  getCloseBountyTokenInstruction,
  getCloseSubmissionInstruction,
  getCommitInstruction,
  getCreateBountySolInstruction,
  getCreateBountyTokenInstruction,
  getRevealInstruction,
  getSubmitProofSolInstruction,
  getSubmitProofTokenInstruction,
  getCloseWinnerRecordInstruction,
  getResizeProofUploadInstruction,
  getWriteProofUploadInstruction,
  getCloseProofUploadInstruction,
  getSubmitUploadedProofSolInstruction,
  getSubmitUploadedProofTokenInstruction,
  identifySudokuBountyInstruction,
  parseSudokuBountyInstruction,
  SUDOKU_BOUNTY_PROGRAM_ADDRESS,
  SudokuBountyInstruction,
} from "../src/generated/index.ts";
import { b58decode, concat, i64le, u16le, u32le, u64le } from "./support/encoding.ts";
import {
  ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
  SYSTEM_PROGRAM_ADDRESS,
  TOKEN_2022_PROGRAM_ADDRESS,
  TOKEN_PROGRAM_ADDRESS,
} from "./support/world.ts";

/** An address of 32 distinct bytes that no other call to this helper repeats. */
function address(seed: number): Address {
  const bytes = Uint8Array.from({ length: 32 }, (_, i) => (seed * 31 + i * 5 + 1) & 0xff);
  return b58encodeAddress(bytes);
}

function noop(seed: number) {
  return createNoopSigner(address(seed));
}

import { b58encode } from "./support/encoding.ts";
function b58encodeAddress(bytes: Uint8Array): Address {
  return b58encode(bytes) as Address;
}

type Flags = "s" | "w" | "sw" | "";

function expectAccounts(ix: Instruction, expected: [Address, Flags][]) {
  const accounts = ix.accounts ?? [];
  expect(accounts.length).toBe(expected.length);
  expected.forEach(([addr, flags], index) => {
    const meta = accounts[index]!;
    expect(meta.address, `account ${index}`).toBe(addr);
    expect(isSignerRole(meta.role), `account ${index} signer`).toBe(flags.includes("s"));
    expect(isWritableRole(meta.role), `account ${index} writable`).toBe(flags.includes("w"));
  });
  expect(ix.programAddress).toBe(SUDOKU_BOUNTY_PROGRAM_ADDRESS);
}

const CELLS = Uint8Array.from({ length: 16 }, (_, i) => (i * 5) % 5);

const ARGS = {
  id: 0x0123_4567_89ab_cdefn,
  boxSide: 2,
  maxWinners: 7,
  mode: 0,
  scheme: 0,
  prizePerWinner: 0xfedc_ba98_7654_3210n,
  commitDeadline: -42n,
  revealDeadline: 0x7000_0000_0000_0001n,
  cells: CELLS,
};

function createData(discriminator: number): Uint8Array {
  return concat(
    Uint8Array.of(discriminator),
    u64le(ARGS.id),
    Uint8Array.of(ARGS.boxSide, ARGS.maxWinners, ARGS.mode),
    u16le(ARGS.scheme),
    u64le(ARGS.prizePerWinner),
    i64le(ARGS.commitDeadline),
    i64le(ARGS.revealDeadline),
    u32le(CELLS.length),
    CELLS,
  );
}

describe("instruction bytes", () => {
  test("create_bounty_sol: 0, id, box_side, max_winners, mode, scheme, prize, deadlines, cells with u32 length", () => {
    const ix = getCreateBountySolInstruction({
      creator: noop(1),
      bounty: address(2),
      ...ARGS,
    });
    expect(Array.from(ix.data)).toEqual(Array.from(createData(0)));
    // 1 + 8 + 1 + 1 + 1 + 2 + 8 + 8 + 8 + 4 + cells
    expect(ix.data.length).toBe(42 + CELLS.length);
  });

  test("create_bounty_token: the same layout under discriminator 1", () => {
    const ix = getCreateBountyTokenInstruction({
      creator: noop(1),
      bounty: address(2),
      mint: address(3),
      creatorTokenAccount: address(4),
      vault: address(5),
      tokenProgram: TOKEN_PROGRAM_ADDRESS,
      ...ARGS,
    });
    expect(Array.from(ix.data)).toEqual(Array.from(createData(1)));
  });

  test("a 256-byte board is written with its length prefix of 256", () => {
    const cells = Uint8Array.from({ length: 256 }, (_, i) => i & 0xf);
    const ix = getCreateBountySolInstruction({
      creator: noop(1),
      bounty: address(2),
      ...ARGS,
      boxSide: 4,
      cells,
    });
    expect(Array.from(ix.data.subarray(38, 42))).toEqual([0, 1, 0, 0]);
    expect(ix.data.length).toBe(42 + 256);
  });

  test("commit: 2 then the 32 commitment bytes", () => {
    const commitment = Uint8Array.from({ length: 32 }, (_, i) => 255 - i);
    const ix = getCommitInstruction({
      solver: noop(1),
      bounty: address(2),
      submission: address(3),
      commitment,
    });
    expect(Array.from(ix.data)).toEqual([2, ...commitment]);
  });

  test("reveal: 3, u32 length, solution", () => {
    const solution = Uint8Array.from({ length: 16 }, (_, i) => i + 1);
    const ix = getRevealInstruction({
      solver: noop(1),
      bounty: address(2),
      submission: address(3),
      solution,
    });
    expect(Array.from(ix.data)).toEqual([3, 16, 0, 0, 0, ...solution]);
  });

  test("the instructions without arguments are one byte: 4, 5, 6, 7, 8", () => {
    expect(Array.from(getClaimSolInstruction({ solver: address(1), bounty: address(2), submission: address(3) }).data)).toEqual([4]);
    expect(
      Array.from(
        getClaimTokenInstruction({
          solver: address(1), bounty: address(2), submission: address(3),
          mint: address(4), vault: address(5), solverTokenAccount: address(6),
          tokenProgram: TOKEN_2022_PROGRAM_ADDRESS,
        }).data,
      ),
    ).toEqual([5]);
    expect(Array.from(getCloseBountySolInstruction({ creator: noop(1), bounty: address(2) }).data)).toEqual([6]);
    expect(
      Array.from(
        getCloseBountyTokenInstruction({
          creator: noop(1), bounty: address(2), mint: address(3),
          vault: address(4), creatorTokenAccount: address(5),
          tokenProgram: TOKEN_PROGRAM_ADDRESS,
        }).data,
      ),
    ).toEqual([7]);
    expect(Array.from(getCloseSubmissionInstruction({ solver: noop(1), submission: address(2), bounty: address(3) }).data)).toEqual([8]);
  });

  test("submit_proof_sol: 9, then the proof with a u32 length; submit_proof_token: 10, the same", () => {
    const proof = Uint8Array.from({ length: 192 }, (_, i) => (i * 13) % 253 + 1);
    const sol = getSubmitProofSolInstruction({
      solver: noop(1), bounty: address(2), winnerRecord: address(3), proof,
    });
    expect(Array.from(sol.data)).toEqual(Array.from(concat(Uint8Array.of(9), u32le(192), proof)));
    const token = getSubmitProofTokenInstruction({
      solver: noop(1), bounty: address(2), winnerRecord: address(3), mint: address(4),
      vault: address(5), solverTokenAccount: address(6), tokenProgram: TOKEN_PROGRAM_ADDRESS, proof,
    });
    expect(Array.from(token.data)).toEqual(Array.from(concat(Uint8Array.of(10), u32le(192), proof)));
    for (const len of [0, 1, 191, 193, 65_536]) {
      const ix = getSubmitProofSolInstruction({
        solver: noop(1), bounty: address(2), winnerRecord: address(3), proof: new Uint8Array(len).fill(7),
      });
      expect(Array.from(ix.data.subarray(1, 5))).toEqual(Array.from(u32le(len)));
      expect(ix.data.length).toBe(5 + len);
    }
  });

  test("close_winner_record: one byte, 11", () => {
    expect(
      Array.from(getCloseWinnerRecordInstruction({ solver: noop(1), winnerRecord: address(2), bounty: address(3) }).data),
    ).toEqual([11]);
  });

  test("resize_proof_upload: 12 and the length as a u32", () => {
    for (const length of [0, 1, 10_240, 0x0102_0304, 0xffff_ffff]) {
      const ix = getResizeProofUploadInstruction({
        solver: noop(1), bounty: address(2), proofUpload: address(3), length,
      });
      expect(Array.from(ix.data)).toEqual(Array.from(concat(Uint8Array.of(12), u32le(length))));
    }
  });

  test("write_proof_upload: 13, the offset as a u32, then the chunk with a u32 length", () => {
    const chunk = Uint8Array.from({ length: 300 }, (_, i) => (i * 11) % 253 + 1);
    const ix = getWriteProofUploadInstruction({
      solver: noop(1), proofUpload: address(2), offset: 0x0a0b_0c0d, chunk,
    });
    expect(Array.from(ix.data)).toEqual(
      Array.from(concat(Uint8Array.of(13), u32le(0x0a0b_0c0d), u32le(300), chunk)),
    );
    for (const len of [0, 1, 965]) {
      const e = getWriteProofUploadInstruction({
        solver: noop(1), proofUpload: address(2), offset: 7, chunk: new Uint8Array(len).fill(9),
      });
      expect(Array.from(e.data.subarray(1, 9))).toEqual(Array.from(concat(u32le(7), u32le(len))));
      expect(e.data.length).toBe(9 + len);
    }
  });

  test("close_proof_upload, submit_uploaded_proof_sol and _token carry no arguments: 14, 15, 16", () => {
    expect(
      Array.from(getCloseProofUploadInstruction({ solver: noop(1), proofUpload: address(2) }).data),
    ).toEqual([14]);
    expect(
      Array.from(
        getSubmitUploadedProofSolInstruction({
          solver: noop(1), bounty: address(2), winnerRecord: address(3), proofUpload: address(4),
        }).data,
      ),
    ).toEqual([15]);
    expect(
      Array.from(
        getSubmitUploadedProofTokenInstruction({
          solver: noop(1), bounty: address(2), winnerRecord: address(3), proofUpload: address(4),
          mint: address(5), vault: address(6), solverTokenAccount: address(7),
          tokenProgram: TOKEN_PROGRAM_ADDRESS,
        }).data,
      ),
    ).toEqual([16]);
  });

  test("each discriminator is identified as its instruction, and parsing reads the accounts back", () => {
    const names = [
      "CreateBountySol", "CreateBountyToken", "Commit", "Reveal", "ClaimSol",
      "ClaimToken", "CloseBountySol", "CloseBountyToken", "CloseSubmission",
      "SubmitProofSol", "SubmitProofToken", "CloseWinnerRecord",
      "ResizeProofUpload", "WriteProofUpload", "CloseProofUpload",
      "SubmitUploadedProofSol", "SubmitUploadedProofToken",
    ] as const;
    names.forEach((name, discriminator) => {
      expect(SudokuBountyInstruction[name]).toBe(discriminator);
      // The generated enum maps a name to its discriminator and back.
      expect(identifySudokuBountyInstruction(Uint8Array.of(discriminator))).toBe(discriminator);
      expect(SudokuBountyInstruction[discriminator as 0]).toBe(names[discriminator]);
    });
    expect(() => identifySudokuBountyInstruction(Uint8Array.of(17))).toThrow();
    const ix = getCommitInstruction({
      solver: noop(1), bounty: address(2), submission: address(3),
      commitment: new Uint8Array(32).fill(9),
    });
    const parsed = parseSudokuBountyInstruction(ix);
    expect(parsed.instructionType).toBe(SudokuBountyInstruction.Commit);
  });
});

describe("account lists of spec 5.3", async () => {
  const signer = await generateKeyPairSigner();
  const a = [0, 1, 2, 3, 4, 5, 6, 7].map(address);

  test("the fixture addresses are all different, so a swapped or missing account cannot pass", () => {
    expect(new Set([...a, signer.address, SYSTEM_PROGRAM_ADDRESS, TOKEN_PROGRAM_ADDRESS, TOKEN_2022_PROGRAM_ADDRESS, ASSOCIATED_TOKEN_PROGRAM_ADDRESS]).size).toBe(13);
  });

  test("create_bounty_sol: creator (s, w), bounty (w), System Program", () => {
    const ix = getCreateBountySolInstruction({ creator: signer, bounty: a[1]!, ...ARGS });
    expectAccounts(ix, [[signer.address, "sw"], [a[1]!, "w"], [SYSTEM_PROGRAM_ADDRESS, ""]]);
  });

  test("create_bounty_token: creator (s, w), bounty (w), mint, creator token account (w), vault (w), token program, ATA program, System Program", () => {
    for (const tokenProgram of [TOKEN_PROGRAM_ADDRESS, TOKEN_2022_PROGRAM_ADDRESS]) {
      const ix = getCreateBountyTokenInstruction({
        creator: signer, bounty: a[1]!, mint: a[2]!, creatorTokenAccount: a[3]!,
        vault: a[4]!, tokenProgram, ...ARGS,
      });
      expectAccounts(ix, [
        [signer.address, "sw"], [a[1]!, "w"], [a[2]!, ""], [a[3]!, "w"], [a[4]!, "w"],
        [tokenProgram, ""], [ASSOCIATED_TOKEN_PROGRAM_ADDRESS, ""], [SYSTEM_PROGRAM_ADDRESS, ""],
      ]);
    }
  });

  test("commit: solver (s, w), bounty (w), submission (w), System Program", () => {
    const ix = getCommitInstruction({ solver: signer, bounty: a[1]!, submission: a[2]!, commitment: new Uint8Array(32) });
    expectAccounts(ix, [[signer.address, "sw"], [a[1]!, "w"], [a[2]!, "w"], [SYSTEM_PROGRAM_ADDRESS, ""]]);
  });

  test("reveal: solver (s), bounty (w), submission (w)", () => {
    const ix = getRevealInstruction({ solver: signer, bounty: a[1]!, submission: a[2]!, solution: new Uint8Array(16) });
    expectAccounts(ix, [[signer.address, "s"], [a[1]!, "w"], [a[2]!, "w"]]);
  });

  test("claim_sol: solver (w), bounty (w), submission (w); the solver need not sign", () => {
    const ix = getClaimSolInstruction({ solver: a[0]!, bounty: a[1]!, submission: a[2]! });
    expectAccounts(ix, [[a[0]!, "w"], [a[1]!, "w"], [a[2]!, "w"]]);
  });

  test("claim_token: solver (w), bounty (w), submission (w), mint, vault (w), solver token account (w), token program", () => {
    for (const tokenProgram of [TOKEN_PROGRAM_ADDRESS, TOKEN_2022_PROGRAM_ADDRESS]) {
      const ix = getClaimTokenInstruction({
        solver: a[0]!, bounty: a[1]!, submission: a[2]!, mint: a[3]!, vault: a[4]!,
        solverTokenAccount: a[5]!, tokenProgram,
      });
      expectAccounts(ix, [
        [a[0]!, "w"], [a[1]!, "w"], [a[2]!, "w"], [a[3]!, ""], [a[4]!, "w"], [a[5]!, "w"],
        [tokenProgram, ""],
      ]);
    }
  });

  test("close_bounty_sol: creator (s, w), bounty (w)", () => {
    const ix = getCloseBountySolInstruction({ creator: signer, bounty: a[1]! });
    expectAccounts(ix, [[signer.address, "sw"], [a[1]!, "w"]]);
  });

  test("close_bounty_token: creator (s, w), bounty (w), mint, vault (w), creator token account (w), token program", () => {
    for (const tokenProgram of [TOKEN_PROGRAM_ADDRESS, TOKEN_2022_PROGRAM_ADDRESS]) {
      const ix = getCloseBountyTokenInstruction({
        creator: signer, bounty: a[1]!, mint: a[2]!, vault: a[3]!, creatorTokenAccount: a[4]!,
        tokenProgram,
      });
      expectAccounts(ix, [
        [signer.address, "sw"], [a[1]!, "w"], [a[2]!, ""], [a[3]!, "w"], [a[4]!, "w"],
        [tokenProgram, ""],
      ]);
    }
  });

  test("close_submission: solver (s, w), submission (w), bounty", () => {
    const ix = getCloseSubmissionInstruction({ solver: signer, submission: a[1]!, bounty: a[2]! });
    expectAccounts(ix, [[signer.address, "sw"], [a[1]!, "w"], [a[2]!, ""]]);
  });

  test("submit_proof_sol: solver (s, w), bounty (w), winner record (w), System Program", () => {
    const ix = getSubmitProofSolInstruction({ solver: signer, bounty: a[1]!, winnerRecord: a[2]!, proof: new Uint8Array(3) });
    expectAccounts(ix, [[signer.address, "sw"], [a[1]!, "w"], [a[2]!, "w"], [SYSTEM_PROGRAM_ADDRESS, ""]]);
  });

  test("submit_proof_token: solver (s, w), bounty (w), winner record (w), mint, vault (w), solver token account (w), token program, System Program", () => {
    for (const tokenProgram of [TOKEN_PROGRAM_ADDRESS, TOKEN_2022_PROGRAM_ADDRESS]) {
      const ix = getSubmitProofTokenInstruction({
        solver: signer, bounty: a[1]!, winnerRecord: a[2]!, mint: a[3]!, vault: a[4]!,
        solverTokenAccount: a[5]!, tokenProgram, proof: new Uint8Array(3),
      });
      expectAccounts(ix, [
        [signer.address, "sw"], [a[1]!, "w"], [a[2]!, "w"], [a[3]!, ""], [a[4]!, "w"], [a[5]!, "w"],
        [tokenProgram, ""], [SYSTEM_PROGRAM_ADDRESS, ""],
      ]);
    }
  });

  test("close_winner_record: solver (s, w), winner record (w), bounty", () => {
    const ix = getCloseWinnerRecordInstruction({ solver: signer, winnerRecord: a[1]!, bounty: a[2]! });
    expectAccounts(ix, [[signer.address, "sw"], [a[1]!, "w"], [a[2]!, ""]]);
  });

  test("resize_proof_upload: solver (s, w), bounty, upload (w), System Program", () => {
    const ix = getResizeProofUploadInstruction({ solver: signer, bounty: a[1]!, proofUpload: a[2]!, length: 5 });
    expectAccounts(ix, [[signer.address, "sw"], [a[1]!, ""], [a[2]!, "w"], [SYSTEM_PROGRAM_ADDRESS, ""]]);
  });

  test("write_proof_upload: solver (s), upload (w)", () => {
    const ix = getWriteProofUploadInstruction({ solver: signer, proofUpload: a[1]!, offset: 0, chunk: new Uint8Array(1) });
    expectAccounts(ix, [[signer.address, "s"], [a[1]!, "w"]]);
  });

  test("close_proof_upload: solver (s, w), upload (w)", () => {
    const ix = getCloseProofUploadInstruction({ solver: signer, proofUpload: a[1]! });
    expectAccounts(ix, [[signer.address, "sw"], [a[1]!, "w"]]);
  });

  test("submit_uploaded_proof_sol: the accounts of submit_proof_sol with the upload, read-only, after the record", () => {
    const ix = getSubmitUploadedProofSolInstruction({
      solver: signer, bounty: a[1]!, winnerRecord: a[2]!, proofUpload: a[3]!,
    });
    expectAccounts(ix, [
      [signer.address, "sw"], [a[1]!, "w"], [a[2]!, "w"], [a[3]!, ""], [SYSTEM_PROGRAM_ADDRESS, ""],
    ]);
  });

  test("submit_uploaded_proof_token: the accounts of submit_proof_token with the upload after the record", () => {
    for (const tokenProgram of [TOKEN_PROGRAM_ADDRESS, TOKEN_2022_PROGRAM_ADDRESS]) {
      const ix = getSubmitUploadedProofTokenInstruction({
        solver: signer, bounty: a[1]!, winnerRecord: a[2]!, proofUpload: a[3]!, mint: a[4]!,
        vault: a[5]!, solverTokenAccount: a[6]!, tokenProgram,
      });
      expectAccounts(ix, [
        [signer.address, "sw"], [a[1]!, "w"], [a[2]!, "w"], [a[3]!, ""], [a[4]!, ""], [a[5]!, "w"],
        [a[6]!, "w"], [tokenProgram, ""], [SYSTEM_PROGRAM_ADDRESS, ""],
      ]);
    }
  });

  test("the program addresses written into the lists are the real ones", () => {
    expect(Array.from(b58decode(SYSTEM_PROGRAM_ADDRESS))).toEqual(new Array<number>(32).fill(0));
    expect(TOKEN_PROGRAM_ADDRESS).toBe("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
    expect(TOKEN_2022_PROGRAM_ADDRESS).toBe("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
    expect(ASSOCIATED_TOKEN_PROGRAM_ADDRESS).toBe("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
  });

  test("roles follow the Kit numbering used above", () => {
    expect(AccountRole.WRITABLE_SIGNER).toBe(3);
    expect(AccountRole.READONLY).toBe(0);
  });
});
