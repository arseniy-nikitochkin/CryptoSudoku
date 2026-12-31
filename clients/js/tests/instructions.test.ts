// Every instruction sent through the generated client to the real program
// (target/deploy/sudoku_bounty.so) in LiteSVM, with the real SPL Token,
// Token-2022 and Associated Token Account programs. Both account types are
// decoded by the client and each field is compared with a value the test knows
// on its own: the arguments it sent, the clock it set, balances, and addresses
// it derived with tests/support/encoding.ts. One failing call per instruction
// shows that the client names the program error (spec 5.7).

import { AccountRole, generateKeyPairSigner, type Address } from "@solana/kit";
import { findAssociatedTokenPda } from "@solana-program/token";
import { describe, expect, test } from "vitest";
import {
  fetchBounty,
  fetchMaybeBounty,
  fetchMaybeSubmission,
  fetchSubmission,
  getSudokuBountyErrorMessage,
  SUDOKU_BOUNTY_ERROR__ACCOUNT_NOT_WRITABLE,
  SUDOKU_BOUNTY_ERROR__AMOUNT_OVERFLOW,
  SUDOKU_BOUNTY_ERROR__CLAIM_NOT_OPEN,
  SUDOKU_BOUNTY_ERROR__CLOSE_NOT_ALLOWED,
  SUDOKU_BOUNTY_ERROR__COMMIT_CLOSED,
  SUDOKU_BOUNTY_ERROR__COMMITMENT_MISMATCH,
  SUDOKU_BOUNTY_ERROR__DESTINATION_NOT_OWNED,
  SUDOKU_BOUNTY_ERROR__INVALID_GIVENS,
  SUDOKU_BOUNTY_ERROR__INVALID_SOLUTION,
  SUDOKU_BOUNTY_ERROR__INVALID_WINNER_COUNT,
  SUDOKU_BOUNTY_ERROR__NOT_VERIFIED,
  SUDOKU_BOUNTY_ERROR__REVEAL_NOT_OPEN,
  SUDOKU_BOUNTY_ERROR__UNSUPPORTED_MINT_EXTENSION,
  SUDOKU_BOUNTY_ERROR__UNSUPPORTED_MODE,
  SUDOKU_BOUNTY_ERROR__UNSUPPORTED_SCHEME,
  SUDOKU_BOUNTY_ERROR__WRONG_ASSET,
  SUDOKU_BOUNTY_PROGRAM_ADDRESS,
  type SudokuBountyError,
} from "../src/generated/index.ts";
import {
  b58decode,
  commitmentOf,
  findPda,
  u64le,
  utf8,
} from "./support/encoding.ts";
import {
  createWorld,
  exists,
  givensOf,
  lamportsOf,
  NOW,
  paddedCells,
  SLOT,
  setClock,
  solvedBoard,
  TOKEN_2022_PROGRAM_ADDRESS,
  TOKEN_PROGRAM_ADDRESS,
  tokenBalance,
  type Signer,
  type World,
} from "./support/world.ts";

const PROGRAM = SUDOKU_BOUNTY_PROGRAM_ADDRESS as string;
const ZERO_ADDRESS = "11111111111111111111111111111111" as Address;

const BOX = 2;
const ID = 0x0123_4567_89ab_cdefn; // above 2**53
const PRIZE = 5_000_000n;
const WINNERS = 2;
const COMMIT_DEADLINE = NOW + 1_000n;
const REVEAL_DEADLINE = NOW + 100_000n;
const REVEAL_OPENS = COMMIT_DEADLINE + 60n; // spec 5.2: REVEAL_GAP
const SOLUTION = solvedBoard(BOX);

function bountyPda(creator: string, id: bigint): Address {
  return findPda(PROGRAM, [utf8("bounty"), b58decode(creator), u64le(id)])
    .address as Address;
}

function submissionPda(bounty: string, solver: string): Address {
  return findPda(PROGRAM, [
    utf8("submission"),
    b58decode(bounty),
    b58decode(solver),
  ]).address as Address;
}

type CreateOptions = {
  id?: bigint;
  maxWinners?: number;
  prize?: bigint;
  mode?: number;
  scheme?: number;
  cells?: Uint8Array;
  boxSide?: number;
  commitDeadline?: bigint;
  revealDeadline?: bigint;
};

function createArgs(o: CreateOptions = {}) {
  return {
    id: o.id ?? ID,
    boxSide: o.boxSide ?? BOX,
    maxWinners: o.maxWinners ?? WINNERS,
    mode: o.mode ?? 0,
    scheme: o.scheme ?? 0,
    prizePerWinner: o.prize ?? PRIZE,
    commitDeadline: o.commitDeadline ?? COMMIT_DEADLINE,
    revealDeadline: o.revealDeadline ?? REVEAL_DEADLINE,
    cells: o.cells ?? givensOf(BOX),
  };
}

function createSol(w: World, creator: Signer, o: CreateOptions = {}) {
  const args = createArgs(o);
  const bounty = bountyPda(creator.address, args.id);
  const ix = w.client.sudokuBounty.instructions.createBountySol({
    creator,
    bounty,
    ...args,
  });
  return { ix, bounty, args };
}

async function commit(
  w: World,
  solver: Signer,
  bounty: Address,
  solution: Uint8Array = SOLUTION,
) {
  const submission = submissionPda(bounty, solver.address);
  await w.send(
    w.client.sudokuBounty.instructions.commit({
      solver,
      bounty,
      submission,
      commitment: commitmentOf(bounty, solver.address, solution),
    }),
  );
  return submission;
}

function revealIx(
  w: World,
  solver: Signer,
  bounty: Address,
  solution: Uint8Array = SOLUTION,
) {
  return w.client.sudokuBounty.instructions.reveal({
    solver,
    bounty,
    submission: submissionPda(bounty, solver.address),
    solution,
  });
}

function rentOf(w: World, length: number): bigint {
  return w.svm.minimumBalanceForRentExemption(BigInt(length));
}

function bumpOf(seeds: Uint8Array[]): number {
  return findPda(PROGRAM, seeds).bump;
}

describe("SOL bounty: the lifecycle through the generated client", () => {
  test("create, commit, reveal, claim, close and close_submission succeed and decode as expected", async () => {
    const w = await createWorld();
    const creator = await w.actor();
    const [a, b, c] = [await w.actor(), await w.actor(), await w.actor()] as [
      Signer,
      Signer,
      Signer,
    ];
    const total = PRIZE * BigInt(WINNERS);
    const creatorStart = lamportsOf(w, creator.address);

    // create_bounty_sol
    const { ix, bounty, args } = createSol(w, creator);
    await w.send(ix);
    const created = await fetchBounty(w.client.rpc, bounty);
    expect(created.address).toBe(bounty);
    expect(created.programAddress).toBe(SUDOKU_BOUNTY_PROGRAM_ADDRESS);
    expect(created.data).toEqual({
      discriminator: 1,
      version: 1,
      bump: bumpOf([utf8("bounty"), b58decode(creator.address), u64le(ID)]),
      asset: 0,
      boxSide: 2,
      maxWinners: 2,
      winnersLen: 0,
      claimed: 0,
      refunded: 0,
      mode: 0,
      scheme: 0,
      creator: creator.address,
      mint: ZERO_ADDRESS,
      vault: ZERO_ADDRESS,
      id: ID,
      prizePerWinner: PRIZE,
      createdSlot: SLOT,
      commitDeadline: COMMIT_DEADLINE,
      revealDeadline: REVEAL_DEADLINE,
      commitCount: 0,
      winners: new Array<number>(32).fill(0),
      cells: expect.anything(),
    });
    expect(Array.from(created.data.cells)).toEqual(
      Array.from(paddedCells(args.cells)),
    );
    // The prize sits in the Bounty account on top of the rent deposit.
    expect(lamportsOf(w, bounty)).toBe(rentOf(w, 536) + total);
    expect(lamportsOf(w, creator.address)).toBe(
      creatorStart - rentOf(w, 536) - total,
    );

    // commit, three solvers: sequence numbers 0, 1, 2
    setClock(w.svm, SLOT + 5n, NOW + 10n);
    const subA = await commit(w, a, bounty);
    const subB = await commit(w, b, bounty);
    const subC = await commit(w, c, bounty);
    expect((await fetchBounty(w.client.rpc, bounty)).data.commitCount).toBe(3);
    const stored = await fetchSubmission(w.client.rpc, subA);
    expect(stored.data).toEqual({
      discriminator: 2,
      version: 1,
      bump: bumpOf([
        utf8("submission"),
        b58decode(bounty),
        b58decode(a.address),
      ]),
      state: 1,
      bounty,
      solver: a.address,
      commitment: expect.anything(),
      seq: 0,
      bountyCreatedSlot: SLOT,
    });
    expect(Array.from(stored.data.commitment)).toEqual(
      Array.from(commitmentOf(bounty, a.address, SOLUTION)),
    );
    expect((await fetchSubmission(w.client.rpc, subB)).data.seq).toBe(1);
    expect((await fetchSubmission(w.client.rpc, subC)).data.seq).toBe(2);
    expect(lamportsOf(w, subA)).toBe(rentOf(w, 112));

    // reveal, A and B, once the gap has passed
    setClock(w.svm, SLOT + 100n, REVEAL_OPENS);
    await w.send(revealIx(w, a, bounty));
    await w.send(revealIx(w, b, bounty));
    const revealed = await fetchBounty(w.client.rpc, bounty);
    expect(revealed.data.winnersLen).toBe(2);
    expect(revealed.data.winners.slice(0, 3)).toEqual([0, 1, 0]);
    expect((await fetchSubmission(w.client.rpc, subA)).data.state).toBe(2);
    expect((await fetchSubmission(w.client.rpc, subB)).data.state).toBe(2);

    // claim_sol for A and B: seq below N, so before reveal_deadline. The relayer
    // sends them; the solver does not sign.
    for (const [solver, sub, claimedAfter] of [
      [a, subA, 1],
      [b, subB, 2],
    ] as const) {
      const before = lamportsOf(w, solver.address);
      await w.send(
        w.client.sudokuBounty.instructions.claimSol({
          solver: solver.address,
          bounty,
          submission: sub,
        }),
      );
      expect(lamportsOf(w, solver.address)).toBe(
        before + PRIZE + rentOf(w, 112),
      );
      expect(exists(w, sub)).toBe(false);
      expect((await fetchBounty(w.client.rpc, bounty)).data.claimed).toBe(
        claimedAfter,
      );
    }

    // close_bounty_sol: all N prizes are paid, so it may close before reveal_deadline
    const creatorBefore = lamportsOf(w, creator.address);
    const bountyLamports = lamportsOf(w, bounty);
    expect(bountyLamports).toBe(rentOf(w, 536));
    await w.send(
      w.client.sudokuBounty.instructions.closeBountySol({ creator, bounty }),
    );
    expect(exists(w, bounty)).toBe(false);
    expect(lamportsOf(w, creator.address)).toBe(creatorBefore + bountyLamports);

    // close_submission for C, who never revealed, after the Bounty is gone
    const cBefore = lamportsOf(w, c.address);
    await w.send(
      w.client.sudokuBounty.instructions.closeSubmission({
        solver: c,
        submission: subC,
        bounty,
      }),
    );
    expect(exists(w, subC)).toBe(false);
    expect(lamportsOf(w, c.address)).toBe(cBefore + rentOf(w, 112));
  });

  test("close_bounty_sol after reveal_deadline refunds the prizes nobody won and closes", async () => {
    const w = await createWorld();
    const creator = await w.actor();
    const a = await w.actor();
    const { ix, bounty } = createSol(w, creator, { maxWinners: 3 });
    await w.send(ix);
    await commit(w, a, bounty);
    setClock(w.svm, SLOT + 10n, REVEAL_OPENS);
    await w.send(revealIx(w, a, bounty));
    const sub = submissionPda(bounty, a.address);
    await w.send(
      w.client.sudokuBounty.instructions.claimSol({
        solver: a.address,
        bounty,
        submission: sub,
      }),
    );
    setClock(w.svm, SLOT + 20n, REVEAL_DEADLINE);
    const creatorBefore = lamportsOf(w, creator.address);
    const held = lamportsOf(w, bounty);
    expect(held).toBe(rentOf(w, 536) + 2n * PRIZE);
    await w.send(
      w.client.sudokuBounty.instructions.closeBountySol({ creator, bounty }),
    );
    expect(exists(w, bounty)).toBe(false);
    expect(lamportsOf(w, creator.address)).toBe(creatorBefore + held);
  });

  test("a later winner is paid from reveal_deadline", async () => {
    const w = await createWorld();
    const creator = await w.actor();
    const [a, b] = [await w.actor(), await w.actor()] as [Signer, Signer];
    const { ix, bounty } = createSol(w, creator, { maxWinners: 1 });
    await w.send(ix);
    await commit(w, a, bounty);
    await commit(w, b, bounty);
    setClock(w.svm, SLOT + 10n, REVEAL_OPENS);
    // b has seq 1, not below N = 1: verified, but not payable yet.
    await w.send(revealIx(w, b, bounty));
    const subB = submissionPda(bounty, b.address);
    await w.expectError(
      w.client.sudokuBounty.instructions.claimSol({
        solver: b.address,
        bounty,
        submission: subB,
      }),
      SUDOKU_BOUNTY_ERROR__CLAIM_NOT_OPEN,
    );
    setClock(w.svm, SLOT + 20n, REVEAL_DEADLINE);
    const before = lamportsOf(w, b.address);
    await w.send(
      w.client.sudokuBounty.instructions.claimSol({
        solver: b.address,
        bounty,
        submission: subB,
      }),
    );
    expect(lamportsOf(w, b.address)).toBe(before + PRIZE + rentOf(w, 112));
    await w.send(
      w.client.sudokuBounty.instructions.closeBountySol({ creator, bounty }),
    );
    expect(exists(w, bounty)).toBe(false);
  });
});

describe("one failing call per instruction names its program error (SOL)", () => {
  test("create_bounty_sol: mode 1 with scheme 0 is UnsupportedScheme (spec 15.10)", async () => {
    const w = await createWorld();
    const creator = await w.actor();
    const { ix } = createSol(w, creator, { mode: 1 });
    await w.expectError(ix, SUDOKU_BOUNTY_ERROR__UNSUPPORTED_SCHEME);
    expect(
      getSudokuBountyErrorMessage(SUDOKU_BOUNTY_ERROR__UNSUPPORTED_SCHEME),
    ).toMatch(/scheme/i);
  });

  test("create_bounty_sol: a mode other than 0 or 1 is UnsupportedMode", async () => {
    const w = await createWorld();
    const creator = await w.actor();
    const { ix } = createSol(w, creator, { mode: 2 });
    await w.expectError(ix, SUDOKU_BOUNTY_ERROR__UNSUPPORTED_MODE);
    expect(
      getSudokuBountyErrorMessage(SUDOKU_BOUNTY_ERROR__UNSUPPORTED_MODE),
    ).toMatch(/mode/i);
  });

  test("create_bounty_sol: other creation errors carry their own names", async () => {
    const w = await createWorld();
    const creator = await w.actor();
    const duplicateGiven = new Uint8Array(16);
    duplicateGiven[0] = 1;
    duplicateGiven[1] = 1;
    const cases: [CreateOptions, SudokuBountyError][] = [
      [{ cells: duplicateGiven }, SUDOKU_BOUNTY_ERROR__INVALID_GIVENS],
      [{ maxWinners: 0 }, SUDOKU_BOUNTY_ERROR__INVALID_WINNER_COUNT],
      [
        { prize: 2n ** 63n, maxWinners: 2 },
        SUDOKU_BOUNTY_ERROR__AMOUNT_OVERFLOW,
      ],
    ];
    for (const [options, code] of cases) {
      const { ix } = createSol(w, creator, options);
      await w.expectError(ix, code);
    }
  });

  test("commit: at commit_deadline is CommitClosed", async () => {
    const w = await createWorld();
    const creator = await w.actor();
    const a = await w.actor();
    const { ix, bounty } = createSol(w, creator);
    await w.send(ix);
    setClock(w.svm, SLOT + 1n, COMMIT_DEADLINE);
    await w.expectError(
      w.client.sudokuBounty.instructions.commit({
        solver: a,
        bounty,
        submission: submissionPda(bounty, a.address),
        commitment: commitmentOf(bounty, a.address, SOLUTION),
      }),
      SUDOKU_BOUNTY_ERROR__COMMIT_CLOSED,
    );
  });

  test("reveal: before the gap has passed is RevealNotOpen; a different solution is CommitmentMismatch", async () => {
    const w = await createWorld();
    const creator = await w.actor();
    const a = await w.actor();
    const { ix, bounty } = createSol(w, creator);
    await w.send(ix);
    await commit(w, a, bounty);
    setClock(w.svm, SLOT + 1n, REVEAL_OPENS - 1n);
    await w.expectError(
      revealIx(w, a, bounty),
      SUDOKU_BOUNTY_ERROR__REVEAL_NOT_OPEN,
    );
    setClock(w.svm, SLOT + 2n, REVEAL_OPENS);
    const other = SOLUTION.slice();
    other[0] = (other[0]! % 4) + 1;
    await w.expectError(
      revealIx(w, a, bounty, other),
      SUDOKU_BOUNTY_ERROR__COMMITMENT_MISMATCH,
    );
  });

  test("reveal: a committed but invalid solution is InvalidSolution", async () => {
    const w = await createWorld();
    const creator = await w.actor();
    const a = await w.actor();
    const { ix, bounty } = createSol(w, creator);
    await w.send(ix);
    const bad = SOLUTION.slice();
    bad[0] = (bad[0]! % 4) + 1;
    await commit(w, a, bounty, bad);
    setClock(w.svm, SLOT + 1n, REVEAL_OPENS);
    await w.expectError(
      revealIx(w, a, bounty, bad),
      SUDOKU_BOUNTY_ERROR__INVALID_SOLUTION,
    );
  });

  test("claim_sol: a submission that was never revealed is NotVerified", async () => {
    const w = await createWorld();
    const creator = await w.actor();
    const a = await w.actor();
    const { ix, bounty } = createSol(w, creator);
    await w.send(ix);
    const sub = await commit(w, a, bounty);
    setClock(w.svm, SLOT + 1n, REVEAL_OPENS);
    await w.expectError(
      w.client.sudokuBounty.instructions.claimSol({
        solver: a.address,
        bounty,
        submission: sub,
      }),
      SUDOKU_BOUNTY_ERROR__NOT_VERIFIED,
    );
  });

  test("close_bounty_sol: before reveal_deadline with prizes unpaid is CloseNotAllowed", async () => {
    const w = await createWorld();
    const creator = await w.actor();
    const { ix, bounty } = createSol(w, creator);
    await w.send(ix);
    await w.expectError(
      w.client.sudokuBounty.instructions.closeBountySol({ creator, bounty }),
      SUDOKU_BOUNTY_ERROR__CLOSE_NOT_ALLOWED,
    );
  });

  test("close_submission: a submission that is in the winners list is CloseNotAllowed", async () => {
    const w = await createWorld();
    const creator = await w.actor();
    const a = await w.actor();
    const { ix, bounty } = createSol(w, creator);
    await w.send(ix);
    const sub = await commit(w, a, bounty);
    setClock(w.svm, SLOT + 1n, REVEAL_OPENS);
    await w.send(revealIx(w, a, bounty));
    await w.expectError(
      w.client.sudokuBounty.instructions.closeSubmission({
        solver: a,
        submission: sub,
        bounty,
      }),
      SUDOKU_BOUNTY_ERROR__CLOSE_NOT_ALLOWED,
    );
  });

  test("commit with the bounty passed read-only is AccountNotWritable", async () => {
    const w = await createWorld();
    const creator = await w.actor();
    const a = await w.actor();
    const { ix, bounty } = createSol(w, creator);
    await w.send(ix);
    const built = w.client.sudokuBounty.instructions.commit({
      solver: a,
      bounty,
      submission: submissionPda(bounty, a.address),
      commitment: commitmentOf(bounty, a.address, SOLUTION),
    });
    // Same instruction with the bounty's writable flag removed (a plain
    // instruction, so it is sent by the client directly, not by the bound sender).
    const readOnlyBounty = {
      programAddress: built.programAddress,
      data: built.data,
      accounts: built.accounts.map((meta) =>
        meta.address === bounty ? { ...meta, role: AccountRole.READONLY } : meta,
      ),
    };
    await w.expectError(
      readOnlyBounty,
      SUDOKU_BOUNTY_ERROR__ACCOUNT_NOT_WRITABLE,
    );
  });

  test("the fetchMaybe functions report an absent account instead of throwing", async () => {
    const w = await createWorld();
    const creator = await w.actor();
    const { bounty } = createSol(w, creator);
    expect((await fetchMaybeBounty(w.client.rpc, bounty)).exists).toBe(false);
    expect((await fetchMaybeSubmission(w.client.rpc, bounty)).exists).toBe(
      false,
    );
  });
});

const TOKEN_PROGRAMS: [string, Address][] = [
  ["SPL Token", TOKEN_PROGRAM_ADDRESS],
  ["Token-2022 (plain mint)", TOKEN_2022_PROGRAM_ADDRESS],
];

describe.each(TOKEN_PROGRAMS)("token bounty on %s", (_name, tokenProgram) => {
  const expectedAsset = tokenProgram === TOKEN_PROGRAM_ADDRESS ? 1 : 2;

  async function tokenWorld() {
    const w = await createWorld();
    const creator = await w.actor();
    const { mint, authority } = await w.createMint(tokenProgram);
    const creatorTokens = await w.tokenAccount(
      tokenProgram,
      mint.address,
      creator.address,
      { authority, amount: 1_000_000_000n },
    );
    return { w, creator, mint, creatorTokens };
  }

  async function vaultOf(bounty: Address, mint: Address): Promise<Address> {
    return (
      await findAssociatedTokenPda({ owner: bounty, mint, tokenProgram })
    )[0];
  }

  type TW = Awaited<ReturnType<typeof tokenWorld>>;

  async function createToken(t: TW, o: CreateOptions = {}) {
    const args = createArgs(o);
    const bounty = bountyPda(t.creator.address, args.id);
    const vault = await vaultOf(bounty, t.mint.address);
    const ix = t.w.client.sudokuBounty.instructions.createBountyToken({
      creator: t.creator,
      bounty,
      mint: t.mint.address,
      creatorTokenAccount: t.creatorTokens,
      vault,
      tokenProgram,
      ...args,
    });
    return { ix, bounty, vault };
  }

  test("create, commit, reveal, claim, close and close_submission succeed and decode as expected", async () => {
    const t = await tokenWorld();
    const { w, creator, mint, creatorTokens } = t;
    const [a, b, c] = [await w.actor(), await w.actor(), await w.actor()] as [
      Signer,
      Signer,
      Signer,
    ];
    const total = PRIZE * BigInt(WINNERS);

    const { ix, bounty, vault } = await createToken(t);
    await w.send(ix);
    const created = await fetchBounty(w.client.rpc, bounty);
    expect(created.data).toEqual({
      discriminator: 1,
      version: 1,
      bump: bumpOf([utf8("bounty"), b58decode(creator.address), u64le(ID)]),
      asset: expectedAsset,
      boxSide: 2,
      maxWinners: 2,
      winnersLen: 0,
      claimed: 0,
      refunded: 0,
      mode: 0,
      scheme: 0,
      creator: creator.address,
      mint: mint.address,
      vault,
      id: ID,
      prizePerWinner: PRIZE,
      createdSlot: SLOT,
      commitDeadline: COMMIT_DEADLINE,
      revealDeadline: REVEAL_DEADLINE,
      commitCount: 0,
      winners: new Array<number>(32).fill(0),
      cells: expect.anything(),
    });
    expect(tokenBalance(w, vault)).toBe(total);
    expect(tokenBalance(w, creatorTokens)).toBe(1_000_000_000n - total);
    // The pool is tokens: the Bounty account holds only its rent.
    expect(lamportsOf(w, bounty)).toBe(rentOf(w, 536));

    setClock(w.svm, SLOT + 5n, NOW + 10n);
    const subA = await commit(w, a, bounty);
    const subB = await commit(w, b, bounty);
    const subC = await commit(w, c, bounty);
    setClock(w.svm, SLOT + 100n, REVEAL_OPENS);
    await w.send(revealIx(w, a, bounty));
    await w.send(revealIx(w, b, bounty));
    const revealed = await fetchBounty(w.client.rpc, bounty);
    expect(revealed.data.winners.slice(0, 3)).toEqual([0, 1, 0]);

    // claim_token: sent by the relayer; the destination is the solver's associated account
    for (const [solver, sub] of [
      [a, subA],
      [b, subB],
    ] as const) {
      const solverTokens = await w.tokenAccount(
        tokenProgram,
        mint.address,
        solver.address,
      );
      const solverLamports = lamportsOf(w, solver.address);
      await w.send(
        w.client.sudokuBounty.instructions.claimToken({
          solver: solver.address,
          bounty,
          submission: sub,
          mint: mint.address,
          vault,
          solverTokenAccount: solverTokens,
          tokenProgram,
        }),
      );
      expect(tokenBalance(w, solverTokens)).toBe(PRIZE);
      expect(lamportsOf(w, solver.address)).toBe(
        solverLamports + rentOf(w, 112),
      );
      expect(exists(w, sub)).toBe(false);
    }
    expect((await fetchBounty(w.client.rpc, bounty)).data.claimed).toBe(2);
    expect(tokenBalance(w, vault)).toBe(0n);

    // close_bounty_token: the vault and the Bounty are closed, their lamports go to the creator
    const creatorBefore = lamportsOf(w, creator.address);
    const closing = lamportsOf(w, bounty) + lamportsOf(w, vault);
    await w.send(
      w.client.sudokuBounty.instructions.closeBountyToken({
        creator,
        bounty,
        mint: mint.address,
        vault,
        creatorTokenAccount: creatorTokens,
        tokenProgram,
      }),
    );
    expect(exists(w, bounty)).toBe(false);
    expect(exists(w, vault)).toBe(false);
    expect(lamportsOf(w, creator.address)).toBe(creatorBefore + closing);
    expect(tokenBalance(w, creatorTokens)).toBe(1_000_000_000n - total);

    // close_submission
    const cBefore = lamportsOf(w, c.address);
    await w.send(
      w.client.sudokuBounty.instructions.closeSubmission({
        solver: c,
        submission: subC,
        bounty,
      }),
    );
    expect(exists(w, subC)).toBe(false);
    expect(lamportsOf(w, c.address)).toBe(cBefore + rentOf(w, 112));
  });

  test("close_bounty_token after reveal_deadline refunds unwon prizes in tokens", async () => {
    const t = await tokenWorld();
    const { w, creator, mint, creatorTokens } = t;
    const { ix, bounty, vault } = await createToken(t, { maxWinners: 3 });
    await w.send(ix);
    setClock(w.svm, SLOT + 10n, REVEAL_DEADLINE);
    await w.send(
      w.client.sudokuBounty.instructions.closeBountyToken({
        creator,
        bounty,
        mint: mint.address,
        vault,
        creatorTokenAccount: creatorTokens,
        tokenProgram,
      }),
    );
    expect(tokenBalance(w, creatorTokens)).toBe(1_000_000_000n);
    expect(exists(w, bounty)).toBe(false);
    expect(exists(w, vault)).toBe(false);
  });

  test("claim_token: a destination owned by someone else is DestinationNotOwned", async () => {
    const t = await tokenWorld();
    const { w, mint, creatorTokens } = t;
    const a = await w.actor();
    const { ix, bounty, vault } = await createToken(t, { maxWinners: 1 });
    await w.send(ix);
    const sub = await commit(w, a, bounty);
    setClock(w.svm, SLOT + 1n, REVEAL_OPENS);
    await w.send(revealIx(w, a, bounty));
    await w.expectError(
      w.client.sudokuBounty.instructions.claimToken({
        solver: a.address,
        bounty,
        submission: sub,
        mint: mint.address,
        vault,
        solverTokenAccount: creatorTokens, // owned by the creator
        tokenProgram,
      }),
      SUDOKU_BOUNTY_ERROR__DESTINATION_NOT_OWNED,
    );
    expect(tokenBalance(w, vault)).toBe(PRIZE);
  });

  test("close_bounty_token: before reveal_deadline with prizes unpaid is CloseNotAllowed", async () => {
    const t = await tokenWorld();
    const { w, creator, mint, creatorTokens } = t;
    const { ix, bounty, vault } = await createToken(t);
    await w.send(ix);
    await w.expectError(
      w.client.sudokuBounty.instructions.closeBountyToken({
        creator,
        bounty,
        mint: mint.address,
        vault,
        creatorTokenAccount: creatorTokens,
        tokenProgram,
      }),
      SUDOKU_BOUNTY_ERROR__CLOSE_NOT_ALLOWED,
    );
  });

  test("claim_sol on a token bounty is WrongAsset", async () => {
    const t = await tokenWorld();
    const { w } = t;
    const a = await w.actor();
    const { ix, bounty } = await createToken(t, { maxWinners: 1 });
    await w.send(ix);
    const sub = await commit(w, a, bounty);
    setClock(w.svm, SLOT + 1n, REVEAL_OPENS);
    await w.send(revealIx(w, a, bounty));
    await w.expectError(
      w.client.sudokuBounty.instructions.claimSol({
        solver: a.address,
        bounty,
        submission: sub,
      }),
      SUDOKU_BOUNTY_ERROR__WRONG_ASSET,
    );
  });
});

describe("create_bounty_token with a mint the program must refuse", () => {
  test("a Token-2022 mint with the NonTransferable extension is UnsupportedMintExtension", async () => {
    const w = await createWorld();
    const creator = await w.actor();
    const mintAddress = (await generateKeyPairSigner()).address;
    // Mint account bytes built by hand: the 82-byte base mint, zero padding to
    // 165, the account-type byte 1 (Mint), then one extension entry: type 9
    // (NonTransferable) with length 0.
    const data = new Uint8Array(170);
    const view = new DataView(data.buffer);
    view.setUint32(0, 1, true); // mint authority present
    data.fill(7, 4, 36); // mint authority
    data[44] = 6; // decimals
    data[45] = 1; // initialized
    data[165] = 1;
    view.setUint16(166, 9, true);
    view.setUint16(168, 0, true);
    w.svm.setAccount({
      address: mintAddress,
      data,
      executable: false,
      lamports: w.svm.minimumBalanceForRentExemption(170n) as never,
      programAddress: TOKEN_2022_PROGRAM_ADDRESS,
      space: 170n,
    });
    const args = createArgs();
    const bounty = bountyPda(creator.address, args.id);
    const vault = (
      await findAssociatedTokenPda({
        owner: bounty,
        mint: mintAddress,
        tokenProgram: TOKEN_2022_PROGRAM_ADDRESS,
      })
    )[0];
    const someTokenAccount = (await generateKeyPairSigner()).address;
    await w.expectError(
      w.client.sudokuBounty.instructions.createBountyToken({
        creator,
        bounty,
        mint: mintAddress,
        creatorTokenAccount: someTokenAccount,
        vault,
        tokenProgram: TOKEN_2022_PROGRAM_ADDRESS,
        ...args,
      }),
      SUDOKU_BOUNTY_ERROR__UNSUPPORTED_MINT_EXTENSION,
    );
    expect(exists(w, bounty)).toBe(false);
  });
});
