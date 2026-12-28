// A LiteSVM world with the real program loaded at the address the generated
// client exports, the real SPL Token, Token-2022 and Associated Token Account
// programs, and helpers to move the clock, create mints and token accounts and
// send transactions through the generated client.

import {
  createClient,
  generateKeyPairSigner,
  lamports,
  type Address,
  type Instruction,
  type KeyPairSigner,
} from "@solana/kit";
import {
  litesvmConnection,
  litesvmTransactionPlanner,
  litesvmTransactionPlanSendingExecutor,
} from "@solana/kit-plugin-litesvm";
import { payer } from "@solana/kit-plugin-signer";
import {
  getCreateAccountInstruction,
} from "@solana-program/system";
import {
  ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
  findAssociatedTokenPda,
  getCreateAssociatedTokenIdempotentInstructionAsync,
  getInitializeMint2Instruction,
  getMintSize,
  getMintToInstruction,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token";
import { Clock } from "litesvm";
import { expect } from "vitest";
import {
  isSudokuBountyError,
  SUDOKU_BOUNTY_PROGRAM_ADDRESS,
  sudokuBountyProgram,
  type SudokuBountyError,
} from "../../src/generated/index.ts";

export const PROGRAM_ID = SUDOKU_BOUNTY_PROGRAM_ADDRESS;
export const TOKEN_2022_PROGRAM_ADDRESS =
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb" as Address;
export const SYSTEM_PROGRAM_ADDRESS =
  "11111111111111111111111111111111" as Address;
export { ASSOCIATED_TOKEN_PROGRAM_ADDRESS, TOKEN_PROGRAM_ADDRESS };

const PROGRAM_PATH = new URL(
  "../../../../target/deploy/sudoku_bounty.so",
  import.meta.url,
).pathname;

/** The clock at the start of every test (the Rust tests use the same). */
export const NOW = 1_700_000_000n;
export const SLOT = 1_000n;

export type Signer = KeyPairSigner;

export async function createWorld() {
  const base = createClient().use(litesvmConnection());
  const svm = base.svm;
  svm.addProgramFromFile(PROGRAM_ID, PROGRAM_PATH);
  setClock(svm, SLOT, NOW);

  // One funded account pays every fee, so the balances of the actors in a test
  // change only by what the program does.
  const relayer = await generateKeyPairSigner();
  svm.airdrop(relayer.address, lamports(1_000_000_000_000n));
  const client = base
    .use(payer(relayer))
    .use(litesvmTransactionPlanner())
    .use(litesvmTransactionPlanSendingExecutor())
    .use(sudokuBountyProgram());

  async function actor(sol = 100_000_000_000n): Promise<Signer> {
    const signer = await generateKeyPairSigner();
    svm.airdrop(signer.address, lamports(sol));
    return signer;
  }

  /** Sends one instruction built by the generated client. */
  async function send(ix: { sendTransaction: () => Promise<unknown> }) {
    svm.expireBlockhash();
    return await ix.sendTransaction();
  }

  /** Sends plain instructions (mints, token accounts) with the relayer paying. */
  async function sendPlain(...instructions: Instruction[]) {
    svm.expireBlockhash();
    return await client.sendTransaction(instructions);
  }

  /**
   * Runs `ix` and checks that it fails with the program error `code`, which the
   * generated client must identify by its named constant, and with no other.
   */
  async function expectError<
    I extends Instruction & { sendTransaction?: () => Promise<unknown> },
  >(ix: I, code: SudokuBountyError, otherCodes: SudokuBountyError[] = []) {
    svm.expireBlockhash();
    let caught: unknown;
    try {
      // A plain instruction (one a test altered) is sent by the client directly.
      if (ix.sendTransaction) await ix.sendTransaction();
      else await client.sendTransaction([ix]);
    } catch (error) {
      caught = error;
    }
    expect(caught, "the transaction must fail").toBeDefined();
    // The sender wraps the instruction error in a "failed to send" error.
    const failure = (caught as { cause?: unknown }).cause ?? caught;
    const message = { instructions: { 0: ix } };
    expect(isSudokuBountyError(failure, message, code)).toBe(true);
    for (const other of otherCodes) {
      expect(isSudokuBountyError(failure, message, other)).toBe(false);
    }
    // A different code does not match.
    expect(
      isSudokuBountyError(failure, message, (code + 1) as SudokuBountyError),
    ).toBe(false);
  }

  async function createMint(
    tokenProgram: Address,
    decimals = 6,
  ): Promise<{ mint: Signer; authority: Signer }> {
    const mint = await generateKeyPairSigner();
    const authority = await actor(1_000_000_000n);
    const space = BigInt(getMintSize());
    await sendPlain(
      getCreateAccountInstruction({
        payer: relayer,
        newAccount: mint,
        lamports: svm.minimumBalanceForRentExemption(space),
        space,
        programAddress: tokenProgram,
      }),
      getInitializeMint2Instruction(
        { mint: mint.address, decimals, mintAuthority: authority.address },
        { programAddress: tokenProgram },
      ),
    );
    return { mint, authority };
  }

  /** The associated token account of `owner`, created if missing, optionally funded. */
  async function tokenAccount(
    tokenProgram: Address,
    mint: Address,
    owner: Address,
    funding?: { authority: Signer; amount: bigint },
  ): Promise<Address> {
    const [ata] = await findAssociatedTokenPda({
      owner,
      mint,
      tokenProgram,
    });
    const ixs: Instruction[] = [
      await getCreateAssociatedTokenIdempotentInstructionAsync({
        payer: relayer,
        owner,
        mint,
        tokenProgram,
      }),
    ];
    if (funding) {
      ixs.push(
        getMintToInstruction(
          {
            mint,
            token: ata,
            mintAuthority: funding.authority,
            amount: funding.amount,
          },
          { programAddress: tokenProgram },
        ),
      );
    }
    await sendPlain(...ixs);
    return ata;
  }

  return {
    svm,
    client,
    relayer,
    actor,
    send,
    sendPlain,
    expectError,
    createMint,
    tokenAccount,
  };
}

export type World = Awaited<ReturnType<typeof createWorld>>;

export function setClock(
  svm: World["svm"],
  slot: bigint,
  unixTimestamp: bigint,
) {
  const current = svm.getClock();
  svm.setClock(
    new Clock(
      slot,
      current.epochStartTimestamp,
      current.epoch,
      current.leaderScheduleEpoch,
      unixTimestamp,
    ),
  );
}

/** Token balance by the SPL account layout: the amount is the u64 at offset 64. */
export function tokenBalance(world: World, account: Address): bigint {
  const maybe = world.svm.getAccount(account);
  if (!maybe.exists) throw new Error(`no token account ${account}`);
  return new DataView(
    maybe.data.buffer,
    maybe.data.byteOffset,
    maybe.data.byteLength,
  ).getBigUint64(64, true);
}

export function lamportsOf(world: World, account: Address): bigint {
  return world.svm.getBalance(account) ?? 0n;
}

export function exists(world: World, account: Address): boolean {
  return world.svm.getAccount(account).exists;
}

// --- Boards (spec 5.5), written here from the rule, not taken from the program

/** A solved board: cell (r, c) holds (b * (r mod b) + floor(r / b) + c) mod n + 1. */
export function solvedBoard(boxSide: number): Uint8Array {
  const n = boxSide * boxSide;
  const cells = new Uint8Array(n * n);
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      cells[r * n + c] =
        ((boxSide * (r % boxSide) + Math.floor(r / boxSide) + c) % n) + 1;
    }
  }
  return cells;
}

/** The solved board with every third cell blank: the givens of a test bounty. */
export function givensOf(boxSide: number): Uint8Array {
  const cells = solvedBoard(boxSide);
  for (let i = 0; i < cells.length; i += 3) cells[i] = 0;
  return cells;
}

/** The givens padded with zeros to the 256 bytes the account stores. */
export function paddedCells(cells: Uint8Array): Uint8Array {
  const out = new Uint8Array(256);
  out.set(cells);
  return out;
}
