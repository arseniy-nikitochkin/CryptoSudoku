/**
 * The program's instructions as the simulation runs them: spec 5.3 with
 * every check in the order of `program/src` (catalogued in `program.ts`),
 * the effects of 5.3 and 5.6, proof mode as 15.10 has it, with a stub
 * verifier where the program's begins, and the chunked STARK preview's
 * instructions, which only the simulation has (spec 8).
 *
 * Each factory takes what the client derived (addresses, bumps) and returns
 * a `SimIx`. Anything asynchronous, such as the reveal's SHA-256, is
 * computed by the runtime in the instruction's `prepare` step, from the
 * instruction's own data and accounts, never taken from the client, so
 * running it stays synchronous and atomic.
 */

import type { Address } from "@solana/kit";
import { type BoxSide, isBoxSide } from "../../sudoku/board.ts";
import {
  checkGivens,
  checkSolution,
  type InvalidGivensFailure,
  type InvalidSolutionFailure,
} from "../../sudoku/rules.ts";
import { rentExemptMinimum } from "../amounts.ts";
import { bytesEqual, computeCommitment, knownCommitment, toHex } from "../commitment.ts";
import type { BoardCheckDetail } from "../events.ts";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  BOUNTY_ACCOUNT_SIZE,
  COMPUTE_BUDGET_PROGRAM_ID,
  type InstructionName,
  instructionDataSize,
  MAX_SCHEDULE,
  MAX_WINNERS,
  MEASURED_COMPUTE_UNITS,
  MIN_COMMIT_WINDOW,
  MIN_PROOF_WINDOW,
  MIN_REVEAL_WINDOW,
  PROGRAM_ID,
  REVEAL_GAP,
  SUBMISSION_ACCOUNT_SIZE,
  SYSTEM_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  WINNER_RECORD_SIZE,
  ZERO_ADDRESS,
} from "../program.ts";
import { PLONK_CREATE_EXTRA_UNITS, PLONK_EXTRA_UNITS, schemeById } from "../schemes.ts";
import { canStillWin, insertWinner, isWinner, winnersFinal } from "../status.ts";
import { type AssetCode, type BountyAccount, isAllowedMintExtension } from "../types.ts";
import {
  Checker,
  type ExecContext,
  InstructionFailure,
  lamportsOf,
  moveLamports,
  moveTokens,
  party,
  type SimIx,
  setLamports,
  touch,
} from "./execution.ts";
import { STUB_TAG_BYTES, stubProofMatches, stubProofTag } from "./stub-prover.ts";
import type { SimBounty, SimMint, SimTokenAccount, WorldState } from "./world.ts";

/** Largest u64. */
export const U64_MAX = (1n << 64n) - 1n;
/** Bytes of a proof buffer before the proof. Illustrative, simulation only (15.7). */
export const PROOF_BUFFER_HEADER_SIZE = 128;
/** SPL Token account size (5.6). */
export const TOKEN_ACCOUNT_SIZE = 165;
/** Token-2022 account size with `ImmutableOwner`, as the associated token program creates it (5.6). */
export const TOKEN_2022_ACCOUNT_SIZE = 170;

/**
 * Compute units of instructions docs/compute.md does not measure. Placeholders
 * for the simulation, not estimates of any program.
 */
export const PLACEHOLDER_COMPUTE_UNITS = {
  placeholder: true,
  computeBudget: 150,
  createIdempotent: 25_000,
  transfer: 150,
  mintTo: 4_500,
  /** `submit_proof_*` around a preview scheme's stub verifier. */
  submitProofOverhead: 3_000,
  openProofBuffer: 6_000,
  writeProofChunk: 1_500,
  submitBufferedProof: 14_000,
} as const;

/** Where a board check failed, for the check event (spec 5.5; `sudoku/rules.ts` finds it). */
function boardDetail(
  boxSide: BoxSide,
  failure: InvalidGivensFailure | InvalidSolutionFailure,
): BoardCheckDetail {
  const base = {
    kind: "board" as const,
    boxSide,
    cell: null,
    firstCell: null,
    value: null,
    given: null,
    unit: null,
  };
  switch (failure.reason) {
    case "repeat":
      return {
        ...base,
        reason: "repeat",
        cell: failure.cell,
        firstCell: failure.firstCell,
        value: failure.value,
        unit: failure.unit,
      };
    case "given-mismatch":
      return {
        ...base,
        reason: "given-mismatch",
        cell: failure.cell,
        value: failure.value,
        given: failure.given,
      };
    case "empty":
      return { ...base, reason: "empty", cell: failure.cell, value: 0 };
    case "out-of-range":
      return { ...base, reason: "out-of-range", cell: failure.cell, value: failure.value };
    case "length":
      return { ...base, reason: "length" };
  }
}

const fields = {
  bounty: [
    "discriminator",
    "version",
    "bump",
    "asset",
    "box_side",
    "max_winners",
    "winners_len",
    "claimed",
    "refunded",
    "mode",
    "scheme",
    "creator",
    "mint",
    "vault",
    "id",
    "prize_per_winner",
    "created_slot",
    "commit_deadline",
    "reveal_deadline",
    "commit_count",
    "winners",
    "cells",
  ],
  submission: [
    "discriminator",
    "version",
    "bump",
    "state",
    "bounty",
    "solver",
    "commitment",
    "seq",
    "bounty_created_slot",
  ],
  tokenAccount: ["mint", "owner", "amount"],
} as const;

function measured(name: InstructionName, boxSide: number): number {
  const row = MEASURED_COMPUTE_UNITS[name];
  if (!row) return 0;
  return row[boxSide === 2 || boxSide === 3 || boxSide === 4 ? boxSide : 3];
}

/** The asset code for a token program id, or null if it is neither (5.6). */
export function assetCodeOfTokenProgram(tokenProgram: Address): AssetCode | null {
  return tokenProgram === TOKEN_PROGRAM_ID ? 1 : tokenProgram === TOKEN_2022_PROGRAM_ID ? 2 : null;
}

function tokenProgramLabel(tokenProgram: Address): "spl-token" | "token-2022" {
  return tokenProgram === TOKEN_2022_PROGRAM_ID ? "token-2022" : "spl-token";
}

function mustGetMint(world: WorldState, mint: Address): SimMint {
  const found = world.mints.get(mint);
  if (!found) throw new Error(`simulation bug: mint ${mint} missing`);
  return found;
}

function mustGetTokenAccount(world: WorldState, address: Address): SimTokenAccount {
  const found = world.tokenAccounts.get(address);
  if (!found) throw new Error(`simulation bug: token account ${address} missing`);
  return found;
}

/** Closes a program account: every lamport goes to `recipient` (5.3, 5.6 rent returned to whoever paid it). */
function closeProgramAccount(
  ctx: ExecContext,
  address: Address,
  kind: "bounty" | "submission" | "winner-record" | "proof-buffer",
  recipient: Address,
  recipientRole: "creator" | "solver",
): bigint {
  const lamports = lamportsOf(ctx.world, address);
  moveLamports(ctx, party(address, kind), party(recipient, recipientRole), lamports, "rent-return");
  touch(ctx, address, kind, "closed", [], kind === "proof-buffer");
  return lamports;
}

function recordPayout(
  ctx: ExecContext,
  bounty: SimBounty,
  solver: Address,
  seq: number | null,
): void {
  ctx.world.payouts.push({
    bounty: bounty.address,
    bountyCreatedSlot: bounty.createdSlot,
    solver,
    seq,
    amount: bounty.prizePerWinner,
    slot: ctx.slot,
    signature: ctx.signature,
  });
}

// ---------------------------------------------------------------- compute budget, ATA, system, token

/** `SetComputeUnitLimit` (5.8, 7.2 "Landing transactions"). */
export function setComputeUnitLimitIx(): SimIx {
  return {
    program: "compute-budget",
    programId: COMPUTE_BUDGET_PROGRAM_ID,
    name: "SetComputeUnitLimit",
    accounts: [],
    dataBytes: 5,
    computeUnits: PLACEHOLDER_COMPUTE_UNITS.computeBudget,
    provisional: false,
    execute() {},
  };
}

/** `SetComputeUnitPrice`: the priority fee (7.2 "Landing transactions"). */
export function setComputeUnitPriceIx(): SimIx {
  return {
    program: "compute-budget",
    programId: COMPUTE_BUDGET_PROGRAM_ID,
    name: "SetComputeUnitPrice",
    accounts: [],
    dataBytes: 9,
    computeUnits: PLACEHOLDER_COMPUTE_UNITS.computeBudget,
    provisional: false,
    execute() {},
  };
}

/** The associated token program's `CreateIdempotent`: creates `owner`'s token account for `mint` if missing; `payer` pays its rent. */
export function createIdempotentIx(a: {
  readonly payer: Address;
  readonly account: Address;
  readonly owner: Address;
  readonly mint: Address;
  readonly tokenProgram: Address;
}): SimIx {
  return {
    program: "associated-token",
    programId: ASSOCIATED_TOKEN_PROGRAM_ID,
    name: "CreateIdempotent",
    accounts: [a.payer, a.account, a.owner, a.mint, SYSTEM_PROGRAM_ID, a.tokenProgram],
    dataBytes: 1,
    computeUnits: PLACEHOLDER_COMPUTE_UNITS.createIdempotent,
    provisional: false,
    execute(ctx) {
      if (ctx.world.tokenAccounts.has(a.account)) return;
      const program = tokenProgramLabel(a.tokenProgram);
      const size = program === "token-2022" ? TOKEN_2022_ACCOUNT_SIZE : TOKEN_ACCOUNT_SIZE;
      const rent = rentExemptMinimum(size) - lamportsOf(ctx.world, a.account);
      if (
        !moveLamports(
          ctx,
          party(a.payer, "payer"),
          party(a.account, "token-account"),
          rent,
          "rent-deposit",
        )
      ) {
        throw new InstructionFailure(
          "SystemInsufficientLamports",
          null,
          "CreateIdempotent",
          ctx.instructionIndex,
        );
      }
      ctx.world.tokenAccounts.set(a.account, {
        address: a.account,
        mint: a.mint,
        owner: a.owner,
        amount: 0n,
        program,
        dataBytes: size,
      });
      touch(ctx, a.account, "token-account", "created", fields.tokenAccount);
    },
  };
}

/** A faucet's System `Transfer`, as an airdrop lands on a test network. */
export function airdropIx(a: {
  readonly faucet: Address;
  readonly to: Address;
  readonly lamports: bigint;
}): SimIx {
  return {
    program: "system",
    programId: SYSTEM_PROGRAM_ID,
    name: "Transfer",
    accounts: [a.faucet, a.to],
    dataBytes: 12,
    computeUnits: PLACEHOLDER_COMPUTE_UNITS.transfer,
    provisional: false,
    execute(ctx) {
      setLamports(ctx.world, a.faucet, lamportsOf(ctx.world, a.faucet) + a.lamports);
      moveLamports(ctx, party(a.faucet, "faucet"), party(a.to, "payer"), a.lamports, "airdrop");
    },
  };
}

/** `MintTo` from a simulated mint's authority. */
export function mintToIx(a: {
  readonly authority: Address;
  readonly mint: Address;
  readonly account: Address;
  readonly amount: bigint;
}): SimIx {
  return {
    program: "spl-token",
    programId: TOKEN_PROGRAM_ID,
    name: "MintTo",
    accounts: [a.mint, a.account, a.authority],
    dataBytes: 9,
    computeUnits: PLACEHOLDER_COMPUTE_UNITS.mintTo,
    provisional: false,
    execute(ctx) {
      const mint = mustGetMint(ctx.world, a.mint);
      const account = mustGetTokenAccount(ctx.world, a.account);
      mint.supply += a.amount;
      account.amount += a.amount;
      ctx.entries.push({
        type: "balance",
        instructionIndex: ctx.instructionIndex,
        reason: "mint",
        asset: mint.address,
        amount: a.amount,
        decimals: mint.decimals,
        from: null,
        to: party(account.address, "token-account"),
      });
      touch(ctx, account.address, "token-account", "written", ["amount"]);
    },
  };
}

// ---------------------------------------------------------------- create_bounty_* (5.3)

/** Arguments and accounts of `create_bounty_*`. */
export interface CreateBountyArgs {
  readonly creator: Address;
  readonly bounty: Address;
  readonly bump: number;
  readonly id: bigint;
  readonly boxSide: number;
  readonly maxWinners: number;
  readonly mode: number;
  readonly scheme: number;
  readonly prizePerWinner: bigint;
  readonly commitDeadline: number;
  readonly revealDeadline: number;
  readonly cells: Uint8Array;
  /** Null for SOL. `account` is the creator's source token account. */
  readonly token: {
    readonly mint: Address;
    readonly tokenProgram: Address;
    readonly account: Address;
    readonly vault: Address;
  } | null;
}

/**
 * Whether the simulation has a verifier for `scheme` at this board size, as
 * the program has a key (15.10): not 0, not an unknown id, and a size the
 * scheme has. The simulation also has the preview, whose id is above 65,001.
 */
export function proofSchemeValid(scheme: number, boxSide: number): boolean {
  const info = scheme === 0 ? null : schemeById(scheme);
  return info !== null && (info.boxSides as readonly number[]).includes(boxSide);
}

/** The commit-reveal schedule bounds (5.2, `validate_schedule`). */
export function scheduleValid(
  commitDeadline: number,
  revealDeadline: number,
  now: number,
): boolean {
  return (
    commitDeadline >= now + MIN_COMMIT_WINDOW &&
    revealDeadline >= commitDeadline + REVEAL_GAP + MIN_REVEAL_WINDOW &&
    revealDeadline <= now + MAX_SCHEDULE
  );
}

/** The proof-mode schedule (15.10): no commit deadline, an expiry 1 hour to 365 days away. */
export function proofScheduleValid(commitDeadline: number, expiry: number, now: number): boolean {
  return commitDeadline === 0 && expiry >= now + MIN_PROOF_WINDOW && expiry <= now + MAX_SCHEDULE;
}

/** `create_bounty_sol` or `create_bounty_token` (5.3), with mode 1 as 15.10 has it. */
export function createBountyIx(a: CreateBountyArgs): SimIx {
  const name: InstructionName = a.token ? "create_bounty_token" : "create_bounty_sol";
  const accounts = a.token
    ? [
        a.creator,
        a.bounty,
        a.token.mint,
        a.token.account,
        a.token.vault,
        a.token.tokenProgram,
        ASSOCIATED_TOKEN_PROGRAM_ID,
        SYSTEM_PROGRAM_ID,
      ]
    : [a.creator, a.bounty, SYSTEM_PROGRAM_ID];
  return {
    program: "sudoku-bounty",
    programId: PROGRAM_ID,
    name,
    accounts,
    dataBytes: instructionDataSize(name, a.cells.length),
    computeUnits: measured(name, a.boxSide) + (a.scheme === 4 ? PLONK_CREATE_EXTRA_UNITS : 0),
    provisional: false,
    execute(ctx) {
      const c = new Checker(name, ctx);
      const world = ctx.world;
      c.require("mode", a.mode === 1 || (a.mode === 0 && a.scheme === 0));
      const givens = checkGivens(a.boxSide, a.cells);
      c.require("board-size", givens.ok || givens.error !== "InvalidBoard");
      c.require(
        "givens",
        givens.ok,
        undefined,
        !givens.ok && givens.error === "InvalidGivens" && isBoxSide(a.boxSide)
          ? boardDetail(a.boxSide, givens)
          : undefined,
      );
      c.require("winner-count", a.maxWinners >= 1 && a.maxWinners <= MAX_WINNERS);
      c.require("prize", a.prizePerWinner > 0n);
      const total = a.prizePerWinner * BigInt(a.maxWinners);
      c.require("total", total <= U64_MAX);
      if (a.mode === 1) {
        c.require("scheme", proofSchemeValid(a.scheme, a.boxSide));
        c.require(
          "schedule-proof",
          proofScheduleValid(a.commitDeadline, a.revealDeadline, ctx.now),
        );
      } else {
        c.require("schedule", scheduleValid(a.commitDeadline, a.revealDeadline, ctx.now));
      }
      c.require("bounty-unused", !world.bounties.has(a.bounty));

      let mint: SimMint | null = null;
      if (a.token) {
        mint = mustGetMint(world, a.token.mint);
        // The allowlist decides: an extension the program does not recognise is rejected too (5.6).
        c.require("mint-extensions", mint.extensions.every(isAllowedMintExtension));
      }

      const rent = rentExemptMinimum(BOUNTY_ACCOUNT_SIZE) - lamportsOf(world, a.bounty);
      c.require("rent", lamportsOf(world, a.creator) >= rent);
      moveLamports(
        ctx,
        party(a.creator, "creator"),
        party(a.bounty, "bounty"),
        rent,
        "rent-deposit",
      );
      const asset: AssetCode = a.token ? (assetCodeOfTokenProgram(a.token.tokenProgram) ?? 1) : 0;
      const bounty: SimBounty = {
        address: a.bounty,
        discriminator: 1,
        version: 1,
        bump: a.bump,
        asset,
        boxSide: a.boxSide as BountyAccount["boxSide"],
        maxWinners: a.maxWinners,
        winnersLen: 0,
        claimed: 0,
        refunded: false,
        mode: a.mode,
        scheme: a.scheme,
        creator: a.creator,
        mint: a.token ? a.token.mint : ZERO_ADDRESS,
        vault: a.token ? a.token.vault : ZERO_ADDRESS,
        id: a.id,
        prizePerWinner: a.prizePerWinner,
        createdSlot: ctx.slot,
        commitDeadline: a.commitDeadline,
        revealDeadline: a.revealDeadline,
        commitCount: 0,
        winners: [],
        cells: new Uint8Array(a.cells),
      };
      world.bounties.set(a.bounty, bounty);
      world.closedBounties.delete(a.bounty);
      touch(ctx, a.bounty, "bounty", "created", fields.bounty);

      if (a.token && mint) {
        const program = tokenProgramLabel(a.token.tokenProgram);
        const size = program === "token-2022" ? TOKEN_2022_ACCOUNT_SIZE : TOKEN_ACCOUNT_SIZE;
        const existing = world.tokenAccounts.get(a.token.vault);
        const vaultRent = existing
          ? 0n
          : rentExemptMinimum(size) - lamportsOf(world, a.token.vault);
        c.require("vault-rent", lamportsOf(world, a.creator) >= vaultRent);
        if (!existing) {
          moveLamports(
            ctx,
            party(a.creator, "creator"),
            party(a.token.vault, "vault"),
            vaultRent,
            "rent-deposit",
          );
          world.tokenAccounts.set(a.token.vault, {
            address: a.token.vault,
            mint: mint.address,
            owner: a.bounty,
            amount: 0n,
            program,
            dataBytes: size,
          });
          touch(ctx, a.token.vault, "vault", "created", fields.tokenAccount);
        }
        const vault = mustGetTokenAccount(world, a.token.vault);
        c.require(
          "vault-fresh",
          vault.owner === a.bounty && vault.mint === mint.address && vault.amount === 0n,
        );
        const source = world.tokenAccounts.get(a.token.account);
        c.require("deposit", source !== undefined && source.amount >= total);
        if (!source) throw new Error("unreachable");
        const before = vault.amount;
        moveTokens(ctx, mint, source, "creator", vault, "vault", total, "deposit");
        c.require("deposit-exact", vault.amount - before === total);
        touch(ctx, a.token.vault, "vault", "written", ["amount"]);
      } else {
        c.require("deposit", lamportsOf(world, a.creator) >= total);
        moveLamports(ctx, party(a.creator, "creator"), party(a.bounty, "bounty"), total, "deposit");
      }
      c.finish();
    },
  };
}

// ---------------------------------------------------------------- commit (5.3)

/** Arguments and accounts of `commit`. */
export interface CommitArgs {
  readonly solver: Address;
  readonly bounty: Address;
  readonly submission: Address;
  readonly bump: number;
  readonly commitment: Uint8Array;
}

/** `commit` (5.3): first commit creates the Submission; a later one overwrites it with a new number. */
export function commitIx(a: CommitArgs): SimIx {
  return {
    program: "sudoku-bounty",
    programId: PROGRAM_ID,
    name: "commit",
    accounts: [a.solver, a.bounty, a.submission, SYSTEM_PROGRAM_ID],
    dataBytes: instructionDataSize("commit"),
    computeUnits: measured("commit", 3),
    provisional: false,
    execute(ctx) {
      const c = new Checker("commit", ctx);
      const world = ctx.world;
      const b = world.bounties.get(a.bounty);
      c.require("bounty-exists", b !== undefined);
      if (!b) return;
      c.require("mode", b.mode === 0);
      c.require("open", ctx.now < b.commitDeadline);
      c.require("counter", b.commitCount < 0xffff_ffff);
      const existing = world.submissions.get(a.submission);
      if (!existing) {
        const rent = rentExemptMinimum(SUBMISSION_ACCOUNT_SIZE) - lamportsOf(world, a.submission);
        c.require("rent", lamportsOf(world, a.solver) >= rent);
        moveLamports(
          ctx,
          party(a.solver, "solver"),
          party(a.submission, "submission"),
          rent,
          "rent-deposit",
        );
      }
      const seq = b.commitCount;
      world.submissions.set(a.submission, {
        address: a.submission,
        discriminator: 2,
        version: 1,
        bump: a.bump,
        state: 1,
        bounty: a.bounty,
        solver: a.solver,
        commitment: new Uint8Array(a.commitment),
        seq,
        bountyCreatedSlot: b.createdSlot,
      });
      touch(ctx, a.submission, "submission", existing ? "written" : "created", fields.submission);
      b.commitCount = seq + 1;
      touch(ctx, a.bounty, "bounty", "written", ["commit_count"]);
      ctx.results.seq = seq;
      c.finish();
    },
  };
}

// ---------------------------------------------------------------- reveal (5.3)

/** Arguments and accounts of `reveal`. */
export interface RevealArgs {
  readonly solver: Address;
  readonly bounty: Address;
  readonly submission: Address;
  readonly solution: Uint8Array;
  /**
   * Ignored. The program computes the commitment from the revealed solution,
   * the bounty and the signer (5.4, 5.5), and so does the simulation. Kept
   * optional so that callers written against the earlier shape still build;
   * it can be removed once none passes it.
   */
  readonly solutionCommitment?: Uint8Array;
}

/**
 * `reveal` (5.3): verifies and inserts the submission's number into the sorted
 * winners list. The commitment is hashed from this instruction's own
 * solution, bounty and signer: `prepare` computes the SHA-256 before the
 * transaction runs, because WebCrypto is asynchronous and the checks are not.
 */
export function revealIx(a: RevealArgs, boxSide: number): SimIx {
  let prepared: Uint8Array | null = null;
  return {
    program: "sudoku-bounty",
    programId: PROGRAM_ID,
    name: "reveal",
    accounts: [a.solver, a.bounty, a.submission],
    dataBytes: instructionDataSize("reveal", a.solution.length),
    computeUnits: measured("reveal", boxSide),
    provisional: false,
    async prepare() {
      prepared = await computeCommitment(a.bounty, a.solver, a.solution);
    },
    execute(ctx) {
      const c = new Checker("reveal", ctx);
      const world = ctx.world;
      const b = world.bounties.get(a.bounty);
      c.require("bounty-exists", b !== undefined);
      if (!b) return;
      c.require("mode", b.mode === 0);
      c.require("opened", ctx.now >= b.commitDeadline + REVEAL_GAP);
      c.require("not-closed", ctx.now < b.revealDeadline && !b.refunded);
      const sub = world.submissions.get(a.submission);
      c.require("submission-exists", sub !== undefined);
      if (!sub) return;
      c.require("committed", sub.state === 1);
      c.require("same-instance", sub.bountyCreatedSlot === b.createdSlot);
      c.require("can-win", canStillWin(b, sub.seq));
      c.require("length", a.solution.length === b.boxSide * b.boxSide * b.boxSide * b.boxSide);
      const hash = prepared ?? knownCommitment(a.bounty, a.solver, a.solution);
      if (!hash) throw new Error("simulation bug: reveal ran before its commitment was computed");
      c.require("commitment", bytesEqual(hash, sub.commitment));
      const verdict = checkSolution(b.boxSide, b.cells, a.solution);
      c.verdict(
        "solution",
        verdict.ok ? null : verdict.error,
        !verdict.ok && verdict.error === "InvalidSolution"
          ? boardDetail(b.boxSide, verdict)
          : undefined,
      );
      sub.state = 2;
      touch(ctx, a.submission, "submission", "written", ["state"]);
      b.winners = insertWinner(b.winners, sub.seq, b.maxWinners);
      b.winnersLen = b.winners.length;
      touch(ctx, a.bounty, "bounty", "written", ["winners_len", "winners"]);
      ctx.results.seq = sub.seq;
      ctx.results.winner = isWinner(b, sub.seq);
      c.finish();
    },
  };
}

// ---------------------------------------------------------------- claim_* (5.3)

/** Token accounts of a token instruction. `account` is the payee's destination or the creator's account. */
export interface TokenIxAccounts {
  readonly mint: Address;
  readonly tokenProgram: Address;
  readonly vault: Address;
  readonly account: Address;
}

/** Arguments and accounts of `claim_*`. */
export interface ClaimArgs {
  readonly solver: Address;
  readonly bounty: Address;
  readonly submission: Address;
  readonly token: TokenIxAccounts | null;
}

/** `claim_sol` or `claim_token` (5.3): pays one prize and closes the submission. */
export function claimIx(a: ClaimArgs): SimIx {
  const name: InstructionName = a.token ? "claim_token" : "claim_sol";
  const accounts = a.token
    ? [
        a.solver,
        a.bounty,
        a.submission,
        a.token.mint,
        a.token.vault,
        a.token.account,
        a.token.tokenProgram,
      ]
    : [a.solver, a.bounty, a.submission];
  return {
    program: "sudoku-bounty",
    programId: PROGRAM_ID,
    name,
    accounts,
    dataBytes: instructionDataSize(name),
    computeUnits: measured(name, 3),
    provisional: false,
    execute(ctx) {
      const c = new Checker(name, ctx);
      const world = ctx.world;
      const b = world.bounties.get(a.bounty);
      c.require("bounty-exists", b !== undefined);
      if (!b) return;
      const expectedAsset = a.token ? assetCodeOfTokenProgram(a.token.tokenProgram) : 0;
      c.require("asset", b.asset === expectedAsset);
      c.require("mode", b.mode === 0);
      const sub = world.submissions.get(a.submission);
      c.require("submission-exists", sub !== undefined);
      if (!sub) return;
      c.require("verified", sub.state === 2);
      c.require("same-instance", sub.bountyCreatedSlot === b.createdSlot);
      c.require("winner", isWinner(b, sub.seq));
      c.require("open", ctx.now >= b.revealDeadline || sub.seq < b.maxWinners);
      c.require("unpaid", b.claimed < b.winnersLen);
      const prize = b.prizePerWinner;
      if (a.token) {
        const mint = mustGetMint(world, a.token.mint);
        const vault = mustGetTokenAccount(world, a.token.vault);
        const destination = mustGetTokenAccount(world, a.token.account);
        c.require("pay", vault.amount >= prize);
        moveTokens(ctx, mint, vault, "vault", destination, "solver", prize, "prize");
        touch(ctx, vault.address, "vault", "written", ["amount"]);
      } else {
        const spare = lamportsOf(world, a.bounty) - rentExemptMinimum(BOUNTY_ACCOUNT_SIZE);
        c.require("pay", spare >= prize);
        moveLamports(ctx, party(a.bounty, "bounty"), party(a.solver, "solver"), prize, "prize");
      }
      b.claimed += 1;
      touch(ctx, a.bounty, "bounty", "written", ["claimed"]);
      recordPayout(ctx, b, a.solver, sub.seq);
      ctx.results.prize = prize;
      ctx.results.rentReturned = closeProgramAccount(
        ctx,
        a.submission,
        "submission",
        a.solver,
        "solver",
      );
      world.submissions.delete(a.submission);
      c.finish();
    },
  };
}

// ---------------------------------------------------------------- close_bounty_* (5.3)

/** Arguments and accounts of `close_bounty_*`. */
export interface CloseBountyArgs {
  readonly creator: Address;
  readonly bounty: Address;
  readonly token: TokenIxAccounts | null;
}

/** `close_bounty_sol` or `close_bounty_token` (5.3): refunds unwon prizes once, closes once every winner is paid. */
export function closeBountyIx(a: CloseBountyArgs): SimIx {
  const name: InstructionName = a.token ? "close_bounty_token" : "close_bounty_sol";
  const accounts = a.token
    ? [a.creator, a.bounty, a.token.mint, a.token.vault, a.token.account, a.token.tokenProgram]
    : [a.creator, a.bounty];
  return {
    program: "sudoku-bounty",
    programId: PROGRAM_ID,
    name,
    accounts,
    dataBytes: instructionDataSize(name),
    computeUnits: measured(name, 3),
    provisional: false,
    execute(ctx) {
      const c = new Checker(name, ctx);
      const world = ctx.world;
      const b = world.bounties.get(a.bounty);
      c.require("bounty-exists", b !== undefined);
      if (!b) return;
      const expectedAsset = a.token ? assetCodeOfTokenProgram(a.token.tokenProgram) : 0;
      c.require("asset", b.asset === expectedAsset);
      c.require("creator", b.creator === a.creator);
      const knownMode = b.mode === 0 || b.mode === 1;
      c.require(
        "final",
        knownMode && winnersFinal(b, ctx.now),
        knownMode ? undefined : "UnsupportedMode",
      );

      let refund = 0n;
      const mint = a.token ? mustGetMint(world, a.token.mint) : null;
      const vault = a.token ? mustGetTokenAccount(world, a.token.vault) : null;
      if (!b.refunded) {
        refund = BigInt(b.maxWinners - b.winnersLen) * b.prizePerWinner;
        b.refunded = true;
        touch(ctx, a.bounty, "bounty", "written", ["refunded"]);
        if (refund > 0n) {
          if (a.token && mint && vault) {
            const destination = mustGetTokenAccount(world, a.token.account);
            moveTokens(ctx, mint, vault, "vault", destination, "creator", refund, "refund");
            touch(ctx, vault.address, "vault", "written", ["amount"]);
          } else {
            moveLamports(
              ctx,
              party(a.bounty, "bounty"),
              party(a.creator, "creator"),
              refund,
              "refund",
            );
          }
        }
      }
      let closed = false;
      if (b.claimed === b.winnersLen) {
        if (a.token && mint && vault) {
          if (vault.amount > 0n) {
            const destination = mustGetTokenAccount(world, a.token.account);
            moveTokens(
              ctx,
              mint,
              vault,
              "vault",
              destination,
              "creator",
              vault.amount,
              "vault-sweep",
            );
          }
          const lamports = lamportsOf(world, vault.address);
          moveLamports(
            ctx,
            party(vault.address, "vault"),
            party(a.creator, "creator"),
            lamports,
            "rent-return",
          );
          world.tokenAccounts.delete(vault.address);
          touch(ctx, vault.address, "vault", "closed", []);
        }
        closeProgramAccount(ctx, a.bounty, "bounty", a.creator, "creator");
        world.bounties.delete(a.bounty);
        world.closedBounties.set(a.bounty, b);
        closed = true;
      }
      ctx.results.refunded = refund;
      ctx.results.closed = closed;
      c.finish();
    },
  };
}

// ---------------------------------------------------------------- close_submission (5.3)

/** Arguments and accounts of `close_submission`. */
export interface CloseSubmissionArgs {
  readonly solver: Address;
  readonly submission: Address;
  readonly bounty: Address;
}

/** `close_submission` (5.3): recovers the rent of a submission that can never be paid. */
export function closeSubmissionIx(a: CloseSubmissionArgs): SimIx {
  return {
    program: "sudoku-bounty",
    programId: PROGRAM_ID,
    name: "close_submission",
    accounts: [a.solver, a.submission, a.bounty],
    dataBytes: instructionDataSize("close_submission"),
    computeUnits: measured("close_submission", 3),
    provisional: false,
    execute(ctx) {
      const c = new Checker("close_submission", ctx);
      const world = ctx.world;
      const sub = world.submissions.get(a.submission);
      c.require("submission-exists", sub !== undefined);
      if (!sub) return;
      let verdict: "yes" | "no" | "mode" = "yes";
      if (sub.state !== 1) {
        const b = world.bounties.get(sub.bounty);
        if (b && b.createdSlot === sub.bountyCreatedSlot) {
          if (b.mode !== 0) verdict = "mode";
          else verdict = isWinner(b, sub.seq) ? "no" : "yes";
        }
      }
      c.verdict(
        "never-paid",
        verdict === "yes" ? null : verdict === "mode" ? "UnsupportedMode" : "CloseNotAllowed",
      );
      ctx.results.rentReturned = closeProgramAccount(
        ctx,
        a.submission,
        "submission",
        a.solver,
        "solver",
      );
      world.submissions.delete(a.submission);
      c.finish();
    },
  };
}

// ---------------------------------------------------------------- proof mode (15.10)

/** The checks of 15.10 from the mode to the winner record; true when a record of an earlier instance is there. */
function proofAdmission(c: Checker, ctx: ExecContext, b: SimBounty, record: Address): boolean {
  c.require("mode", b.mode === 1);
  c.require("open", ctx.now < b.revealDeadline && !b.refunded);
  c.require("free-slot", b.winnersLen < b.maxWinners);
  c.require("scheme", proofSchemeValid(b.scheme, b.boxSide));
  const existing = ctx.world.winnerRecords.get(record);
  c.require("one-per-wallet", !existing || existing.bountyCreatedSlot !== b.createdSlot);
  return existing !== undefined;
}

/** The effects of 15.10: the winner record, `winners_len`, then one prize through settlement. */
function proofPay(
  c: Checker,
  ctx: ExecContext,
  b: SimBounty,
  a: {
    readonly solver: Address;
    readonly record: Address;
    readonly recordBump: number;
    readonly token: TokenIxAccounts | null;
  },
  recordExists: boolean,
): void {
  const world = ctx.world;
  const rent = recordExists
    ? 0n
    : rentExemptMinimum(WINNER_RECORD_SIZE) - lamportsOf(world, a.record);
  c.require("record-rent", lamportsOf(world, a.solver) >= rent);
  const prize = b.prizePerWinner;
  if (a.token) {
    const vault = mustGetTokenAccount(world, a.token.vault);
    c.require("pay", vault.amount >= prize);
  } else {
    c.require(
      "pay",
      lamportsOf(world, b.address) - rentExemptMinimum(BOUNTY_ACCOUNT_SIZE) >= prize,
    );
  }
  moveLamports(
    ctx,
    party(a.solver, "solver"),
    party(a.record, "winner-record"),
    rent,
    "rent-deposit",
  );
  world.winnerRecords.set(a.record, {
    address: a.record,
    discriminator: 3,
    version: 1,
    bump: a.recordBump,
    bounty: b.address,
    solver: a.solver,
    bountyCreatedSlot: b.createdSlot,
  });
  touch(ctx, a.record, "winner-record", recordExists ? "written" : "created", [
    "discriminator",
    "version",
    "bump",
    "bounty",
    "solver",
    "bounty_created_slot",
  ]);
  b.winnersLen += 1;
  if (a.token) {
    const mint = mustGetMint(world, a.token.mint);
    const vault = mustGetTokenAccount(world, a.token.vault);
    const destination = mustGetTokenAccount(world, a.token.account);
    moveTokens(ctx, mint, vault, "vault", destination, "solver", prize, "prize");
    touch(ctx, vault.address, "vault", "written", ["amount"]);
  } else {
    moveLamports(ctx, party(b.address, "bounty"), party(a.solver, "solver"), prize, "prize");
  }
  b.claimed += 1;
  touch(ctx, b.address, "bounty", "written", ["winners_len", "claimed"]);
  recordPayout(ctx, b, a.solver, null);
  ctx.results.prize = prize;
  ctx.results.winner = true;
}

/** Arguments of `submit_proof_*` (15.10): the proof is the only instruction data. */
export interface SubmitProofArgs {
  readonly solver: Address;
  readonly bounty: Address;
  readonly record: Address;
  readonly recordBump: number;
  readonly proof: Uint8Array;
  readonly token: TokenIxAccounts | null;
  /** The bounty's scheme and board size, read by the client, for the compute it reports; not sent. */
  readonly cost: { readonly scheme: number; readonly boxSide: number };
}

/** Compute units of `submit_proof_*`: measured for a built scheme, the stub's placeholder for a preview. */
function submitProofUnits(name: InstructionName, scheme: number, boxSide: number): number {
  const info = schemeById(scheme);
  if (info?.built) {
    const units = measured(name, boxSide);
    return info.system === "plonk" ? units + PLONK_EXTRA_UNITS[boxSide as BoxSide] : units;
  }
  return (info?.stub.verifyComputeUnits ?? 0) + PLACEHOLDER_COMPUTE_UNITS.submitProofOverhead;
}

/** `submit_proof_sol` or `submit_proof_token` (15.10), with the stub verifier where the program's begins. */
export function submitProofIx(a: SubmitProofArgs): SimIx {
  const name: InstructionName = a.token ? "submit_proof_token" : "submit_proof_sol";
  const accounts = a.token
    ? [
        a.solver,
        a.bounty,
        a.record,
        a.token.mint,
        a.token.vault,
        a.token.account,
        a.token.tokenProgram,
        SYSTEM_PROGRAM_ID,
      ]
    : [a.solver, a.bounty, a.record, SYSTEM_PROGRAM_ID];
  return {
    program: "sudoku-bounty",
    programId: PROGRAM_ID,
    name,
    accounts,
    dataBytes: instructionDataSize(name, a.proof.length),
    computeUnits: submitProofUnits(name, a.cost.scheme, a.cost.boxSide),
    provisional: false,
    execute(ctx) {
      const c = new Checker(name, ctx);
      const b = ctx.world.bounties.get(a.bounty);
      c.require("bounty-exists", b !== undefined);
      if (!b) return;
      const expectedAsset = a.token ? assetCodeOfTokenProgram(a.token.tokenProgram) : 0;
      c.require("asset", b.asset === expectedAsset);
      const recordExists = proofAdmission(c, ctx, b, a.record);
      c.require("public-inputs", true);
      c.require("verify", stubProofMatches(a.proof, b.scheme, b.boxSide, b.cells, a.solver));
      proofPay(c, ctx, b, a, recordExists);
      c.finish();
    },
  };
}

/** Arguments of `open_proof_buffer`. Illustrative, simulation only (15.7). */
export interface OpenProofBufferArgs {
  readonly solver: Address;
  readonly bounty: Address;
  readonly buffer: Address;
  readonly record: Address;
  readonly proofBytes: number;
  readonly chunkBytes: number;
  readonly verifySteps: number;
}

/** `open_proof_buffer`: a buffer bound to the signer and this bounty instance. Simulation only. */
export function openProofBufferIx(a: OpenProofBufferArgs): SimIx {
  return {
    program: "sudoku-bounty",
    programId: PROGRAM_ID,
    name: "open_proof_buffer",
    accounts: [a.solver, a.bounty, a.buffer, SYSTEM_PROGRAM_ID],
    dataBytes: instructionDataSize("open_proof_buffer"),
    computeUnits: PLACEHOLDER_COMPUTE_UNITS.openProofBuffer,
    provisional: true,
    execute(ctx) {
      const c = new Checker("open_proof_buffer", ctx);
      const world = ctx.world;
      const b = world.bounties.get(a.bounty);
      c.require("bounty-exists", b !== undefined);
      if (!b) return;
      proofAdmission(c, ctx, b, a.record);
      const old = world.proofBuffers.get(a.buffer);
      if (old) {
        // A buffer left by an earlier attempt is closed first; its rent returns to the solver.
        closeProgramAccount(ctx, a.buffer, "proof-buffer", a.solver, "solver");
        world.proofBuffers.delete(a.buffer);
      }
      const rent =
        rentExemptMinimum(PROOF_BUFFER_HEADER_SIZE + a.proofBytes) - lamportsOf(world, a.buffer);
      c.require("buffer-rent", lamportsOf(world, a.solver) >= rent);
      moveLamports(
        ctx,
        party(a.solver, "solver"),
        party(a.buffer, "proof-buffer"),
        rent,
        "rent-deposit",
      );
      const chunkCount = Math.ceil(a.proofBytes / a.chunkBytes);
      world.proofBuffers.set(a.buffer, {
        address: a.buffer,
        provisional: true,
        bounty: a.bounty,
        owner: a.solver,
        bountyCreatedSlot: b.createdSlot,
        scheme: b.scheme,
        proofBytes: a.proofBytes,
        chunkBytes: a.chunkBytes,
        chunksWritten: 0,
        chunkCount,
        verifySteps: a.verifySteps,
        verifyStepsDone: 0,
        chunks: new Array<boolean>(chunkCount).fill(false),
        expectedTag: toHex(stubProofTag(b.scheme, b.boxSide, b.cells, a.solver)),
        writtenTag: null,
        rentLamports: rent,
      });
      touch(
        ctx,
        a.buffer,
        "proof-buffer",
        "created",
        ["owner", "bounty", "bounty_created_slot", "proof_len"],
        true,
      );
      c.finish();
    },
  };
}

/** Arguments of `write_proof_chunk`. Illustrative, simulation only. */
export interface WriteProofChunkArgs {
  readonly solver: Address;
  readonly buffer: Address;
  readonly index: number;
  readonly offset: number;
  readonly bytes: Uint8Array;
}

/** `write_proof_chunk`: writes one chunk of about 1,000 bytes (15.7). Simulation only. */
export function writeProofChunkIx(a: WriteProofChunkArgs): SimIx {
  return {
    program: "sudoku-bounty",
    programId: PROGRAM_ID,
    name: "write_proof_chunk",
    accounts: [a.solver, a.buffer],
    dataBytes: instructionDataSize("write_proof_chunk", a.bytes.length),
    computeUnits: PLACEHOLDER_COMPUTE_UNITS.writeProofChunk,
    provisional: true,
    execute(ctx) {
      const c = new Checker("write_proof_chunk", ctx);
      const buffer = ctx.world.proofBuffers.get(a.buffer);
      c.require("buffer-exists", buffer !== undefined);
      if (!buffer) return;
      c.require(
        "chunk-range",
        a.index >= 0 &&
          a.index < buffer.chunkCount &&
          a.offset === a.index * buffer.chunkBytes &&
          a.offset + a.bytes.length <= buffer.proofBytes,
      );
      c.require("not-verifying", buffer.verifyStepsDone === 0);
      if (!buffer.chunks[a.index]) {
        buffer.chunks[a.index] = true;
        buffer.chunksWritten += 1;
      }
      if (a.index === 0) buffer.writtenTag = toHex(a.bytes.subarray(0, STUB_TAG_BYTES));
      touch(ctx, a.buffer, "proof-buffer", "written", ["data"], true);
      c.finish();
    },
  };
}

/** Arguments of `verify_proof_step`. Illustrative, simulation only. */
export interface VerifyProofStepArgs {
  readonly solver: Address;
  readonly bounty: Address;
  readonly buffer: Address;
  readonly step: number;
  readonly computeUnits: number;
}

/** `verify_proof_step`: one transaction of a verification spread over several (15.4). Simulation only. */
export function verifyProofStepIx(a: VerifyProofStepArgs): SimIx {
  return {
    program: "sudoku-bounty",
    programId: PROGRAM_ID,
    name: "verify_proof_step",
    accounts: [a.solver, a.bounty, a.buffer],
    dataBytes: instructionDataSize("verify_proof_step"),
    computeUnits: a.computeUnits,
    provisional: true,
    execute(ctx) {
      const c = new Checker("verify_proof_step", ctx);
      const buffer = ctx.world.proofBuffers.get(a.buffer);
      c.require("buffer-exists", buffer !== undefined);
      if (!buffer) return;
      c.require("complete", buffer.chunksWritten === buffer.chunkCount);
      c.require("step-order", a.step === buffer.verifyStepsDone && a.step < buffer.verifySteps);
      c.require(
        "verify-step",
        buffer.writtenTag !== null && buffer.writtenTag === buffer.expectedTag,
      );
      buffer.verifyStepsDone += 1;
      touch(ctx, a.buffer, "proof-buffer", "written", ["verify_steps_done"], true);
      c.finish();
    },
  };
}

/** Arguments of `submit_buffered_proof_*`. Simulation only. */
export interface SubmitBufferedProofArgs {
  readonly solver: Address;
  readonly bounty: Address;
  readonly record: Address;
  readonly recordBump: number;
  readonly buffer: Address;
  readonly token: TokenIxAccounts | null;
}

/** `submit_buffered_proof_*`: the checks of 15.10 again, pays, closes the buffer. Simulation only. */
export function submitBufferedProofIx(a: SubmitBufferedProofArgs): SimIx {
  const name: InstructionName = a.token
    ? "submit_buffered_proof_token"
    : "submit_buffered_proof_sol";
  const accounts = a.token
    ? [
        a.solver,
        a.bounty,
        a.record,
        a.buffer,
        a.token.mint,
        a.token.vault,
        a.token.account,
        a.token.tokenProgram,
        SYSTEM_PROGRAM_ID,
      ]
    : [a.solver, a.bounty, a.record, a.buffer, SYSTEM_PROGRAM_ID];
  return {
    program: "sudoku-bounty",
    programId: PROGRAM_ID,
    name,
    accounts,
    dataBytes: instructionDataSize(name),
    computeUnits: PLACEHOLDER_COMPUTE_UNITS.submitBufferedProof,
    provisional: true,
    execute(ctx) {
      const c = new Checker(name, ctx);
      const world = ctx.world;
      const b = world.bounties.get(a.bounty);
      c.require("bounty-exists", b !== undefined);
      if (!b) return;
      const expectedAsset = a.token ? assetCodeOfTokenProgram(a.token.tokenProgram) : 0;
      c.require("asset", b.asset === expectedAsset);
      const recordExists = proofAdmission(c, ctx, b, a.record);
      const buffer = world.proofBuffers.get(a.buffer);
      c.require("buffer-exists", buffer !== undefined);
      if (!buffer) return;
      c.require(
        "verified",
        buffer.bountyCreatedSlot === b.createdSlot && buffer.verifyStepsDone === buffer.verifySteps,
      );
      proofPay(c, ctx, b, a, recordExists);
      closeProgramAccount(ctx, a.buffer, "proof-buffer", a.solver, "solver");
      world.proofBuffers.delete(a.buffer);
      c.finish();
    },
  };
}

/** Arguments of `close_winner_record` (15.10). */
export interface CloseWinnerRecordArgs {
  readonly solver: Address;
  readonly record: Address;
  readonly bounty: Address;
}

/** `close_winner_record`: returns a record's rent once its bounty instance is gone (15.10). */
export function closeWinnerRecordIx(a: CloseWinnerRecordArgs): SimIx {
  return {
    program: "sudoku-bounty",
    programId: PROGRAM_ID,
    name: "close_winner_record",
    accounts: [a.solver, a.record, a.bounty],
    dataBytes: instructionDataSize("close_winner_record"),
    computeUnits: measured("close_winner_record", 2),
    provisional: false,
    execute(ctx) {
      const c = new Checker("close_winner_record", ctx);
      const world = ctx.world;
      const record = world.winnerRecords.get(a.record);
      c.require("record-exists", record !== undefined);
      if (!record) return;
      const b = world.bounties.get(record.bounty);
      c.require("bounty-gone", !b || b.createdSlot !== record.bountyCreatedSlot);
      ctx.results.rentReturned = closeProgramAccount(
        ctx,
        a.record,
        "winner-record",
        a.solver,
        "solver",
      );
      world.winnerRecords.delete(a.record);
      c.finish();
    },
  };
}
