/**
 * Runs the simulation's instructions at an exact chain time, so that the
 * boundaries of 5.2 and 5.4 (one second before and at each deadline) are
 * tested exactly, without the gateway's moving clock. The expected values come
 * from the spec; this only builds transactions and reads results.
 */

import type { Address } from "@solana/kit";
import { expect } from "vitest";
import {
  findAssociatedTokenAddress,
  findBountyAddress,
  findSubmissionAddress,
} from "../../src/chain/addresses.ts";
import { computeCommitment } from "../../src/chain/commitment.ts";
import type { ErrorName, InstructionName } from "../../src/chain/program.ts";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "../../src/chain/program.ts";
import {
  type ExecOutcome,
  executeTransaction,
  type SimIx,
} from "../../src/chain/simulated/execution.ts";
import {
  claimIx,
  closeBountyIx,
  closeSubmissionIx,
  commitIx,
  createBountyIx,
  revealIx,
  type TokenIxAccounts,
} from "../../src/chain/simulated/instructions.ts";
import type { SimBounty, SimMint } from "../../src/chain/simulated/world.ts";
import type { Sim } from "./sim.ts";

/** Every (instruction, check id) a test made fail, for the coverage test. */
export const covered = new Set<string>();
export function markCovered(instruction: string, checkId: string | null | undefined): void {
  if (checkId) covered.add(`${instruction}/${checkId}`);
}

export interface CreateOpts {
  creator: Address;
  now: number;
  givens: Uint8Array;
  boxSide?: number;
  winners?: number;
  prize?: bigint;
  commitDeadline?: number;
  revealDeadline?: number;
  id?: bigint;
  mode?: number;
  schemes?: number;
  mint?: SimMint;
}

let idCounter = 1n;

export class Direct {
  private slot: number;
  readonly sim: Sim;
  constructor(sim: Sim) {
    this.sim = sim;
    this.slot = sim.gw.clock.slot + 100_000;
  }

  get world() {
    return this.sim.gw.world;
  }

  fund(address: Address, lamports: bigint): void {
    this.world.lamports.set(address, lamports);
  }

  run(ixs: readonly SimIx[], payer: Address, now: number): ExecOutcome {
    this.slot += 1;
    return executeTransaction(
      this.world,
      { feePayer: payer, signature: `direct-${this.slot}`, instructions: ixs, feeLamports: 5_000n },
      this.slot,
      now,
    );
  }

  /** The program ran every instruction. */
  succeeds(outcome: ExecOutcome) {
    if (!outcome.ok)
      throw new Error(
        `expected success, got ${outcome.reason === "fee" ? "fee" : outcome.failure.message}`,
      );
    return outcome;
  }

  /** The transaction failed at `checkId` of `instruction` with `error`. */
  fails(
    outcome: ExecOutcome,
    instruction: InstructionName,
    error: ErrorName,
    checkId: string,
  ): void {
    expect(outcome.ok, "expected the transaction to fail").toBe(false);
    if (outcome.ok || outcome.reason !== "instruction")
      throw new Error("expected an instruction failure");
    expect({
      instruction: outcome.failure.instruction,
      error: outcome.failure.error,
      checkId: outcome.failure.checkId,
    }).toEqual({ instruction, error, checkId });
    markCovered(instruction, checkId);
  }

  async tokenAccounts(owner: Address, bounty: Address, mint: SimMint): Promise<TokenIxAccounts> {
    const tokenProgram = mint.program === "token-2022" ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID;
    return {
      mint: mint.address,
      tokenProgram,
      vault: await findAssociatedTokenAddress(bounty, tokenProgram, mint.address),
      account: await findAssociatedTokenAddress(owner, tokenProgram, mint.address),
    };
  }

  /** The `create_bounty_*` instruction and the bounty's address. */
  async createIx(o: CreateOpts): Promise<{ ix: SimIx; bounty: Address; id: bigint }> {
    const id = o.id ?? idCounter++;
    const { address, bump } = await findBountyAddress(o.creator, id);
    const commitDeadline = o.commitDeadline ?? o.now + 100;
    const revealDeadline = o.revealDeadline ?? commitDeadline + 60 + 3_600;
    const token = o.mint ? await this.tokenAccounts(o.creator, address, o.mint) : null;
    const ix = createBountyIx({
      creator: o.creator,
      bounty: address,
      bump,
      id,
      boxSide: o.boxSide ?? 2,
      maxWinners: o.winners ?? 2,
      mode: o.mode ?? 0,
      schemes: o.schemes ?? 0,
      prizePerWinner: o.prize ?? 1_000_000n,
      commitDeadline,
      revealDeadline,
      cells: o.givens,
      token,
    });
    return { ix, bounty: address, id };
  }

  async create(
    o: CreateOpts,
  ): Promise<{ bounty: Address; commitDeadline: number; revealDeadline: number; id: bigint }> {
    const { ix, bounty, id } = await this.createIx(o);
    this.succeeds(this.run([ix], o.creator, o.now));
    const b = this.world.bounties.get(bounty) as SimBounty;
    return { bounty, commitDeadline: b.commitDeadline, revealDeadline: b.revealDeadline, id };
  }

  async commitIx(solver: Address, bounty: Address, solution: Uint8Array): Promise<SimIx> {
    const { address, bump } = await findSubmissionAddress(bounty, solver);
    return commitIx({
      solver,
      bounty,
      submission: address,
      bump,
      commitment: await computeCommitment(bounty, solver, solution),
    });
  }

  async revealIx(solver: Address, bounty: Address, solution: Uint8Array): Promise<SimIx> {
    const { address } = await findSubmissionAddress(bounty, solver);
    const b = this.world.bounties.get(bounty) as SimBounty;
    return revealIx(
      {
        solver,
        bounty,
        submission: address,
        solution,
        solutionCommitment: await computeCommitment(bounty, solver, solution),
      },
      b.boxSide,
    );
  }

  async claimIx(
    solver: Address,
    bounty: Address,
    token: TokenIxAccounts | null = null,
  ): Promise<SimIx> {
    const { address } = await findSubmissionAddress(bounty, solver);
    return claimIx({ solver, bounty, submission: address, token });
  }

  closeIx(creator: Address, bounty: Address, token: TokenIxAccounts | null = null): SimIx {
    return closeBountyIx({ creator, bounty, token });
  }

  async closeSubmissionIx(solver: Address, bounty: Address): Promise<SimIx> {
    const { address } = await findSubmissionAddress(bounty, solver);
    return closeSubmissionIx({ solver, submission: address, bounty });
  }
}
