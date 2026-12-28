// Instructions the tests build themselves, with the generated client, sent through the SDK's own
// landing code so that a program error comes back as the SDK reports it.

import {
  AccountRole,
  type Address,
  type Instruction,
  type KeyPairSigner,
  type TransactionSigner,
} from "@solana/kit";
import { getSetComputeUnitLimitInstruction } from "@solana-program/compute-budget";
import {
  findBountyPda,
  findSubmissionPda,
  getClaimSolInstruction,
  getClaimTokenInstruction,
  getCloseBountySolInstruction,
  getCloseBountyTokenInstruction,
  getCloseSubmissionInstruction,
  getCommitInstruction,
  getCreateBountySolInstruction,
  getCreateBountyTokenInstruction,
  getRevealInstruction,
} from "@sudoku-bounty/client";
import { expect } from "vitest";
import { landTransaction, TransactionFailedError } from "../../../src/index.ts";
import { rejectsWith } from "./expect.ts";
import { ATA_PROGRAM, PROGRAM_ID, SYSTEM, type World } from "./world.ts";

const config = { programAddress: PROGRAM_ID };

export const bountyOf = async (creator: Address, id: bigint) =>
  (await findBountyPda({ creator, id }))[0];
export const submissionOf = async (bounty: Address, solver: Address) =>
  (await findSubmissionPda({ bounty, solver }))[0];

/** Lands instructions through the SDK; resolves with what landed, or throws the SDK's error. */
export async function land(
  world: World,
  signers: TransactionSigner[],
  instructions: Instruction[],
) {
  return landTransaction(
    { transport: world.transport, scheduler: world.scheduler, pollMs: 1, readRetries: 0 },
    {
      label: "commit",
      txId: "forced",
      feePayer: world.relayer,
      signers,
      feeAccounts: [],
      feeCap: 10_000n,
      maxSignings: 1,
      async prepare() {
        return { instructions, computeUnits: 400_000 };
      },
    },
  );
}

/** The instructions must fail with the program error `name` (code `code`) at instruction index 2 or below. */
export async function expectProgramError(
  world: World,
  signers: TransactionSigner[],
  instructions: Instruction[],
  name: string,
  code: number,
) {
  const error = await rejectsWith(land(world, signers, instructions), TransactionFailedError, name);
  expect(error.programError, `${name}: ${error.message}`).toEqual({ name, code });
  expect(error.landed).toBe(true);
  return error;
}

/** Changes the role of one account of an instruction. */
export function withRole(ix: Instruction, index: number, role: AccountRole): Instruction {
  const accounts = (ix.accounts ?? []).map((a, i) => (i === index ? { ...a, role } : a));
  return { ...ix, accounts };
}

/** Replaces the address of one account of an instruction (a signer keeps its signer object when `address` is a signer). */
export function withAccount(
  ix: Instruction,
  index: number,
  replacement: Address | KeyPairSigner,
): Instruction {
  const accounts = (ix.accounts ?? []).map((a, i) => {
    if (i !== index) return a;
    if (typeof replacement === "string") {
      const { signer: _signer, ...rest } = a as typeof a & { signer?: unknown };
      return { ...rest, address: replacement };
    }
    return { ...a, address: replacement.address, signer: replacement };
  });
  return { ...ix, accounts };
}

export {
  AccountRole,
  ATA_PROGRAM,
  config,
  getClaimSolInstruction,
  getClaimTokenInstruction,
  getCloseBountySolInstruction,
  getCloseBountyTokenInstruction,
  getCloseSubmissionInstruction,
  getCommitInstruction,
  getCreateBountySolInstruction,
  getCreateBountyTokenInstruction,
  getRevealInstruction,
  getSetComputeUnitLimitInstruction,
  SYSTEM,
};
