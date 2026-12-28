/**
 * The simulated runtime: a transaction's instructions run in order against
 * the world, all or nothing (spec 5.3 effects), each recording its checks in
 * the catalogue's order (`program.ts`) and the money and accounts it moved.
 *
 * Only argument, state, time and funds checks are evaluated; account checks
 * are recorded as not simulated (spec 8). A check whose `when` does not apply
 * is recorded as skipped.
 */

import type { Address } from "@solana/kit";
import type {
  AccountKind,
  BalanceReason,
  CheckDetail,
  CheckStatus,
  Party,
  PartyRole,
  ProgramLabel,
} from "../events.ts";
import {
  type CheckKind,
  type CheckSpec,
  type ErrorName,
  type ExternalInstructionName,
  INSTRUCTIONS,
  type InstructionName,
  type InstructionSpec,
} from "../program.ts";
import type { AssetRef } from "../types.ts";
import {
  cloneWorld,
  restoreWorld,
  type SimMint,
  type SimTokenAccount,
  type WorldState,
} from "./world.ts";

// ---------------------------------------------------------------- trace

/** A check as the runtime evaluated it. */
export interface TraceCheck {
  readonly type: "check";
  readonly instructionIndex: number;
  readonly instruction: InstructionName;
  readonly checkId: string;
  readonly kind: CheckKind;
  readonly status: CheckStatus;
  readonly error: ErrorName | null;
  /** Where a failing board check failed (spec 5.5), when the check knows it. */
  readonly detail?: CheckDetail;
}

/** Money moved. */
export interface TraceBalance {
  readonly type: "balance";
  readonly instructionIndex: number;
  readonly reason: BalanceReason;
  readonly asset: AssetRef;
  readonly amount: bigint;
  readonly decimals: number;
  readonly from: Party | null;
  readonly to: Party | null;
}

/** An account created, written or closed. */
export interface TraceAccount {
  readonly type: "account";
  readonly instructionIndex: number;
  readonly address: Address;
  readonly account: AccountKind;
  readonly change: "created" | "written" | "closed";
  readonly fields: readonly string[];
  readonly provisional: boolean;
}

/** One entry of a transaction's trace, in the order it happened. */
export type TraceEntry = TraceCheck | TraceBalance | TraceAccount;

/** Values instructions report back to the action that sent them. */
export interface ExecResults {
  seq?: number;
  winner?: boolean;
  prize?: bigint;
  refunded?: bigint;
  closed?: boolean;
  rentReturned?: bigint;
}

/** What an instruction sees while it runs. */
export interface ExecContext {
  readonly world: WorldState;
  /** The slot the transaction lands in. */
  readonly slot: number;
  /** `Clock::get()?.unix_timestamp` at that slot. */
  readonly now: number;
  readonly feePayer: Address;
  readonly signature: string;
  readonly entries: TraceEntry[];
  readonly results: ExecResults;
  /** Index of the running instruction in the transaction. */
  instructionIndex: number;
}

/** An instruction failed: the transaction is rolled back. */
export class InstructionFailure extends Error {
  readonly error: ErrorName;
  readonly checkId: string | null;
  readonly instruction: InstructionName | ExternalInstructionName;
  readonly instructionIndex: number;

  constructor(
    error: ErrorName,
    checkId: string | null,
    instruction: InstructionName | ExternalInstructionName,
    instructionIndex: number,
  ) {
    super(`${instruction}: ${error}${checkId ? ` (${checkId})` : ""}`);
    this.name = "InstructionFailure";
    this.error = error;
    this.checkId = checkId;
    this.instruction = instruction;
    this.instructionIndex = instructionIndex;
  }
}

/**
 * Walks an instruction's checks in catalogue order. Every check up to the
 * one being evaluated is accounted for: account checks as not simulated,
 * checks whose `when` does not apply as skipped. Skipping an unconditional
 * simulated check is a bug in the simulation and throws.
 */
export class Checker {
  private readonly spec: InstructionSpec;
  private readonly ctx: ExecContext;
  private readonly index: number;
  private next = 0;

  constructor(name: InstructionName, ctx: ExecContext) {
    this.spec = INSTRUCTIONS[name];
    this.ctx = ctx;
    this.index = ctx.instructionIndex;
  }

  private record(
    check: CheckSpec,
    status: CheckStatus,
    error: ErrorName | null,
    detail?: CheckDetail,
  ): void {
    this.ctx.entries.push({
      type: "check",
      instructionIndex: this.index,
      instruction: this.spec.name,
      checkId: check.id,
      kind: check.kind,
      status,
      error,
      ...(detail ? { detail } : {}),
    });
  }

  private passOver(check: CheckSpec, before: string): void {
    if (check.kind === "account") this.record(check, "not-simulated", null);
    else if (check.when !== null) this.record(check, "skipped", null);
    else
      throw new Error(
        `simulation bug: ${this.spec.name} check ${check.id} was not evaluated before ${before}`,
      );
  }

  private reach(id: string): CheckSpec {
    const checks = this.spec.checks;
    let j = this.next;
    while (j < checks.length && checks[j]?.id !== id) j++;
    const target = checks[j];
    if (!target)
      throw new Error(
        `simulation bug: ${this.spec.name} has no check ${id} after position ${this.next}`,
      );
    for (let k = this.next; k < j; k++) {
      const c = checks[k];
      if (c) this.passOver(c, id);
    }
    this.next = j + 1;
    return target;
  }

  /**
   * Evaluates check `id`: passes when `ok`, else fails with `error` or the
   * check's own error. `detail` says where a failing board check failed.
   */
  require(id: string, ok: boolean, error?: ErrorName, detail?: CheckDetail): void {
    const check = this.reach(id);
    if (ok) {
      this.record(check, "pass", null);
      return;
    }
    const raised = error ?? check.error;
    if (raised === null) throw new Error(`simulation bug: check ${id} cannot fail`);
    this.record(check, "fail", raised, detail);
    throw new InstructionFailure(raised, id, this.spec.name, this.index);
  }

  /** Evaluates check `id` from a computed verdict: null passes, an error name fails. */
  verdict(id: string, error: ErrorName | null, detail?: CheckDetail): void {
    this.require(id, error === null, error ?? undefined, detail);
  }

  /** Accounts for the checks after the last one evaluated. */
  finish(): void {
    const checks = this.spec.checks;
    for (let k = this.next; k < checks.length; k++) {
      const c = checks[k];
      if (c) this.passOver(c, "the end");
    }
    this.next = checks.length;
  }
}

// ---------------------------------------------------------------- instructions

/** One simulated instruction, built with everything it needs. */
export interface SimIx {
  readonly program: ProgramLabel;
  readonly programId: Address;
  readonly name: InstructionName | ExternalInstructionName;
  /** Account addresses in instruction order (5.3), for the transaction size. */
  readonly accounts: readonly Address[];
  /** Instruction data bytes, discriminator included. */
  readonly dataBytes: number;
  /** Compute units it consumes: measured (docs/compute.md) where known, else a placeholder. */
  readonly computeUnits: number;
  readonly provisional: boolean;
  /**
   * Asynchronous work the runtime does before the transaction runs, from the
   * instruction's own data, such as the SHA-256 that `reveal` computes from
   * the revealed solution (5.4, 5.5). Running stays synchronous and atomic.
   */
  prepare?(): Promise<void>;
  /** Runs against `ctx.world`; throws `InstructionFailure`. */
  execute(ctx: ExecContext): void;
}

/** Runs every instruction's `prepare`, in order. The pipeline calls it before preflight and execution. */
export async function prepareInstructions(instructions: readonly SimIx[]): Promise<void> {
  for (const ix of instructions) await ix.prepare?.();
}

// ---------------------------------------------------------------- ledger

/** Lamports held by an address. */
export function lamportsOf(world: WorldState, address: Address): bigint {
  return world.lamports.get(address) ?? 0n;
}

/** Sets an address's lamports; zero removes the entry. */
export function setLamports(world: WorldState, address: Address, value: bigint): void {
  if (value === 0n) world.lamports.delete(address);
  else world.lamports.set(address, value);
}

/** A party of a movement of money. */
export function party(address: Address, role: PartyRole): Party {
  return { address, role };
}

/** Moves lamports and records it; false, with nothing moved, when `from` holds too few. */
export function moveLamports(
  ctx: ExecContext,
  from: Party,
  to: Party,
  amount: bigint,
  reason: BalanceReason,
): boolean {
  if (amount <= 0n) return true;
  const have = lamportsOf(ctx.world, from.address);
  if (have < amount) return false;
  setLamports(ctx.world, from.address, have - amount);
  setLamports(ctx.world, to.address, lamportsOf(ctx.world, to.address) + amount);
  ctx.entries.push({
    type: "balance",
    instructionIndex: ctx.instructionIndex,
    reason,
    asset: "SOL",
    amount,
    decimals: 9,
    from,
    to,
  });
  return true;
}

/** The token account of `owner` for `mint`, if any. */
export function tokenAccountOf(
  world: WorldState,
  owner: Address,
  mint: Address,
): SimTokenAccount | null {
  for (const account of world.tokenAccounts.values()) {
    if (account.owner === owner && account.mint === mint) return account;
  }
  return null;
}

/** Moves tokens between two token accounts of `mint` and records it; false when `from` holds too few. */
export function moveTokens(
  ctx: ExecContext,
  mint: SimMint,
  from: SimTokenAccount,
  fromRole: PartyRole,
  to: SimTokenAccount,
  toRole: PartyRole,
  amount: bigint,
  reason: BalanceReason,
): boolean {
  if (amount <= 0n) return true;
  if (from.amount < amount) return false;
  from.amount -= amount;
  to.amount += amount;
  ctx.entries.push({
    type: "balance",
    instructionIndex: ctx.instructionIndex,
    reason,
    asset: mint.address,
    amount,
    decimals: mint.decimals,
    from: party(from.address, fromRole),
    to: party(to.address, toRole),
  });
  return true;
}

/** Records an account change. */
export function touch(
  ctx: ExecContext,
  address: Address,
  account: AccountKind,
  change: "created" | "written" | "closed",
  fields: readonly string[],
  provisional = false,
): void {
  ctx.entries.push({
    type: "account",
    instructionIndex: ctx.instructionIndex,
    address,
    account,
    change,
    fields,
    provisional,
  });
}

// ---------------------------------------------------------------- transactions

/** A transaction to run. */
export interface ExecRequest {
  readonly feePayer: Address;
  readonly signature: string;
  /** Every instruction, the compute-budget ones included, in order. */
  readonly instructions: readonly SimIx[];
  readonly feeLamports: bigint;
}

/** How a run came out. */
export type ExecOutcome =
  | {
      readonly ok: true;
      readonly entries: readonly TraceEntry[];
      readonly results: ExecResults;
      readonly computeUnits: number;
    }
  | {
      readonly ok: false;
      readonly reason: "instruction";
      /** The fee, and the checks up to the failing one; the effects were rolled back. */
      readonly entries: readonly TraceEntry[];
      readonly failure: InstructionFailure;
      readonly computeUnits: number;
    }
  /** The fee payer cannot pay the fee: the transaction is refused before it runs. */
  | { readonly ok: false; readonly reason: "fee" };

/**
 * Runs a transaction against `world` at `slot` and `now`: the fee first, then
 * every instruction, rolled back on the first failure (the fee stays paid).
 */
export function executeTransaction(
  world: WorldState,
  request: ExecRequest,
  slot: number,
  now: number,
): ExecOutcome {
  if (lamportsOf(world, request.feePayer) < request.feeLamports)
    return { ok: false, reason: "fee" };
  const entries: TraceEntry[] = [];
  const ctx: ExecContext = {
    world,
    slot,
    now,
    feePayer: request.feePayer,
    signature: request.signature,
    entries,
    results: {},
    instructionIndex: 0,
  };
  if (request.feeLamports > 0n) {
    setLamports(world, request.feePayer, lamportsOf(world, request.feePayer) - request.feeLamports);
    entries.push({
      type: "balance",
      instructionIndex: -1,
      reason: "fee",
      asset: "SOL",
      amount: request.feeLamports,
      decimals: 9,
      from: party(request.feePayer, "payer"),
      to: null,
    });
  }
  const snapshot = cloneWorld(world);
  let computeUnits = 0;
  for (let i = 0; i < request.instructions.length; i++) {
    const ix = request.instructions[i];
    if (!ix) continue;
    ctx.instructionIndex = i;
    try {
      ix.execute(ctx);
      computeUnits += ix.computeUnits;
    } catch (error) {
      if (!(error instanceof InstructionFailure)) throw error;
      restoreWorld(world, snapshot);
      computeUnits += Math.round(ix.computeUnits / 2);
      return {
        ok: false,
        reason: "instruction",
        entries: entries.filter((e) => e.type === "check" || e.instructionIndex === -1),
        failure: error,
        computeUnits,
      };
    }
  }
  return { ok: true, entries, results: ctx.results, computeUnits };
}

/** Runs a transaction on a copy of `world`, as an RPC's preflight simulation does. */
export function simulateTransaction(
  world: WorldState,
  request: ExecRequest,
  slot: number,
  now: number,
): ExecOutcome {
  return executeTransaction(cloneWorld(world), request, slot, now);
}
