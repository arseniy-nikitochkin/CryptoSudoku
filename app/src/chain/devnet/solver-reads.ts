/**
 * A solver's reads on devnet (spec 8 "What a closed account no longer tells").
 *
 * A solver's status is one SDK `getStatus`: the clock, the Bounty and the
 * Submission or winner record in one answer, at or after the slot at which
 * this browser last saw that Submission and the slot of the answer kept. When
 * the Bounty is closed, the Bounty, the Submission and the winner record are
 * read again in one answer: a Submission still there did not win and its rent
 * can be recovered; a winner record still there won and its rent can be
 * recovered; a Submission that is gone is decided by the record (`views.ts`). When that answer holds the
 * Bounty after all, nothing is decided on it: the status is read again, and
 * when the answers keep disagreeing, what was last known is shown, or the read
 * fails.
 *
 * An absence is only "not found": an account of the program that does not
 * decode is an error (REVIEW 2).
 */

import type { Address } from "@solana/kit";
import {
  decodeBounty,
  decodeSubmission,
  decodeWinnerRecord,
  InvalidAccountError,
  NetworkError,
  type BountyStatus as SdkStatus,
  type SubmissionAccount as SdkSubmission,
  type WinnerRecordAccount as SdkWinnerRecord,
  type WinnerRecordListing,
} from "@sudoku-bounty/sdk";
import { findSubmissionAddress, findWinnerRecordAddress } from "../addresses.ts";
import type { ProofUploadAccount, SolverStatus } from "../types.ts";
import { type Kept, keep, type Listing, later, mapLimited, Runs, usable } from "./read-cache.ts";
import type { ReadsDeps } from "./reads.ts";
import { sameBoardInCommit, toSolverStatus } from "./views.ts";

/** Solver statuses read at once for a list of submissions. */
const PARALLEL_READS = 3;
/** Status reads whose answer the closed-bounty read contradicts, before nothing is decided. */
const ROUNDS = 2;

type WithSolver = SdkStatus & { readonly solver: NonNullable<SdkStatus["solver"]> };

/** What a solver read found. */
type SolverRead =
  | { readonly kind: "status"; readonly status: WithSolver }
  /** The Bounty is closed and the solver's Submission is still there. */
  | { readonly kind: "closed"; readonly submission: SdkSubmission }
  /** The Bounty is closed and the solver's winner record is still there. */
  | { readonly kind: "record-left"; readonly record: SdkWinnerRecord }
  /** No Bounty, and no Submission of the solver. */
  | { readonly kind: "gone" };

/** What the solver reads need from the shared reads (`reads.ts`). */
export interface SolverHost {
  readonly deps: ReadsDeps;
  /** The `invalidate` count now. */
  epoch(): number;
  /** The slot reads of `bounty` must be at or after. */
  floorOf(bounty: Address): bigint;
  /** The slot every list must be at or after. */
  globalFloor(): bigint;
  assertNotBlocked(): void;
  getListing(): Promise<Listing>;
  /** Keeps a bounty's status read at `slot`. */
  keepStatus(status: SdkStatus, slot: bigint, epoch: number, at: number): SdkStatus;
}

/** The solver reads of one devnet gateway. */
export class SolverReads {
  private readonly solvers = new Map<string, Kept<SolverRead>>();
  private readonly runs = new Runs<SolverRead>();
  private readonly host: SolverHost;

  constructor(host: SolverHost) {
    this.host = host;
  }

  private get deps(): ReadsDeps {
    return this.host.deps;
  }

  /** Whether the solver's last read status says a reveal now also claims. */
  peekAlsoClaims(bounty: Address, solver: Address): boolean {
    const read = this.solvers.get(`${bounty}/${solver}`)?.value;
    const next = read?.kind === "status" ? read.status.solver.nextAction : null;
    return next?.kind === "reveal" && next.alsoClaims;
  }

  /** The slot a solver's answer must be at or after: its bounty's, or the last at which this browser saw its Submission. */
  private floor(bounty: Address, solver: Address): bigint {
    const seen = this.deps.session.submissions.get(solver, bounty)?.seenSlot ?? 0n;
    return later(seen, this.host.floorOf(bounty));
  }

  private read(bounty: Address, solver: Address): Promise<SolverRead> {
    const key = `${bounty}/${solver}`;
    const kept = this.solvers.get(key);
    const epoch = this.host.epoch();
    if (usable(kept, epoch, this.floor(bounty, solver))) return Promise.resolve(kept.value);
    return this.runs.run(key, epoch, () => this.readSolver(bounty, solver, key));
  }

  private async readSolver(bounty: Address, solver: Address, key: string): Promise<SolverRead> {
    const epoch = this.host.epoch();
    const at = Date.now();
    const before = this.solvers.get(key);
    // Never below what is kept: an answer from a lagging node is not taken.
    const floor = later(this.floor(bounty, solver), before?.slot ?? 0n);
    this.host.assertNotBlocked();
    const give = (slot: bigint, value: SolverRead) =>
      keep(this.solvers, key, { at, epoch, slot, value }).value;
    // A bounty last seen closed is read with the Submission straight away: one request.
    if (before && before.value.kind !== "status") {
      const closed = await this.closedBounty(bounty, solver, floor);
      if (closed) return give(closed.slot, closed.value);
    }
    for (let round = 0; round < ROUNDS; round++) {
      let status: WithSolver;
      try {
        // The solver's own client: its solutions kept in memory only count too.
        const read = await this.deps.session.clientFor(solver).getStatus(bounty, {
          solver,
          ...(floor > 0n ? { minContextSlot: floor } : {}),
        });
        // A status read with a solver has the solver's side.
        status = read as WithSolver;
      } catch (error) {
        const gone =
          error instanceof InvalidAccountError &&
          error.address === bounty &&
          error.reason === "not-found";
        if (!gone) throw this.deps.mapError(error, bounty, solver);
        const closed = await this.closedBounty(bounty, solver, floor);
        if (closed) return give(closed.slot, closed.value);
        // The Bounty is there in the second answer: its status is read again.
        continue;
      }
      const slot = status.contextSlot ?? floor;
      this.host.keepStatus(status, slot, epoch, at);
      const submission = status.solver.mode === "commit-reveal" ? status.solver.submission : null;
      if (submission !== null && status.solver.belongsToThisInstance) {
        this.deps.session.submissions.seen(
          solver,
          bounty,
          status.account.createdSlot,
          submission.seq,
          slot,
        );
      }
      return give(slot, { kind: "status", status });
    }
    // The answers disagree on whether the Bounty is there: nothing is decided on them.
    if (before) return before.value;
    throw this.deps.mapError(
      new NetworkError("The endpoint's answers disagree on whether the bounty exists."),
      bounty,
      solver,
    );
  }

  /**
   * The Bounty, the solver's Submission and winner record in one answer at or
   * after `floor`, when the Bounty is not there; null when an account of the
   * program is.
   */
  private async closedBounty(
    bounty: Address,
    solver: Address,
    floor: bigint,
  ): Promise<{ readonly slot: bigint; readonly value: SolverRead } | null> {
    const program = this.deps.session.program;
    const [address, recordAddress] = await Promise.all([
      findSubmissionAddress(bounty, solver, program).then((found) => found.address),
      findWinnerRecordAddress(bounty, solver, program).then((found) => found.address),
    ]);
    let answer: Awaited<ReturnType<ReadsDeps["session"]["readTogether"]>>;
    try {
      answer = await this.deps.session.readTogether([bounty, address, recordAddress], floor);
    } catch (error) {
      throw this.deps.mapError(error, bounty, solver);
    }
    const [bountyAccount = null, submissionAccount = null, recordAccount = null] = answer.value;
    const found = decodeBounty(bounty, bountyAccount, program);
    if (found.ok || found.error.reason !== "not-found") return null;
    const slot = answer.contextSlot;
    const decoded = decodeSubmission(address, submissionAccount, program);
    if (!decoded.ok) {
      if (decoded.error.reason !== "not-found")
        throw this.deps.mapError(decoded.error, bounty, solver);
      const left = decodeWinnerRecord(recordAddress, recordAccount, program);
      if (left.ok) return { slot, value: { kind: "record-left", record: left.account } };
      if (left.error.reason === "not-found") return { slot, value: { kind: "gone" } };
      throw this.deps.mapError(left.error, bounty, solver);
    }
    const submission = decoded.account;
    this.deps.session.submissions.seen(
      solver,
      bounty,
      submission.bountyCreatedSlot,
      submission.seq,
      slot,
    );
    return { slot, value: { kind: "closed", submission } };
  }

  async getSolverStatus(bounty: Address, solver: Address): Promise<SolverStatus | null> {
    await this.deps.gate();
    const listing = await this.host.getListing();
    const read = await this.read(bounty, solver);
    const status = read.kind === "status" ? read.status : null;
    let anyStored = false;
    try {
      anyStored = (await this.deps.session.store.list({ bounty, solver })).length > 0;
    } catch {
      // A store that cannot be read stores nothing here.
    }
    return toSolverStatus({
      bounty,
      solver,
      status,
      left: read.kind === "closed" ? read.submission : null,
      leftRecord: read.kind === "record-left" ? read.record : null,
      record: this.deps.session.submissions.get(solver, bounty),
      anyStored,
      sameBoard: status === null ? [] : sameBoardInCommit(status.account, listing.statuses),
    });
  }

  /** Bounties with a Submission of the solver, and those this browser recorded one on, gone ones included. */
  async listSolverStatuses(solver: Address): Promise<readonly SolverStatus[]> {
    await this.deps.gate();
    this.host.assertNotBlocked();
    const epoch = this.host.epoch();
    const at = Date.now();
    const floor = this.host.globalFloor();
    let listed: Awaited<ReturnType<ReadsDeps["session"]["listBountiesAt"]>>;
    // Winner records whose bounty instance is gone: their rent can be recovered (7.5).
    let records: WinnerRecordListing[];
    try {
      [listed, records] = await Promise.all([
        this.deps.session.listBountiesAt({ solver }, floor),
        this.deps.session.readerAt(floor).listWinnerRecords({ solver }),
      ]);
    } catch (error) {
      throw this.deps.mapError(error, null, solver);
    }
    for (const status of listed.statuses) this.host.keepStatus(status, listed.slot, epoch, at);
    const bounties = new Set<Address>(listed.statuses.map((s) => s.bounty));
    for (const listing of records) bounties.add(listing.record.bounty);
    for (const record of this.deps.session.submissions.list(solver)) bounties.add(record.bounty);
    const all = await mapLimited([...bounties], PARALLEL_READS, (bounty) =>
      this.getSolverStatus(bounty, solver),
    );
    return all.filter((s): s is SolverStatus => s !== null);
  }

  /** The solver's proof uploads that are still open, their deposits with them (spec 7.5, 8). */
  async listProofUploads(solver: Address): Promise<readonly ProofUploadAccount[]> {
    await this.deps.gate();
    this.host.assertNotBlocked();
    try {
      const uploads = await this.deps.session
        .readerAt(this.host.globalFloor())
        .listProofUploads({ solver });
      return uploads.map((u) => ({
        address: u.address,
        bounty: u.bounty,
        solver: u.solver,
        proofBytes: u.proofLength,
        lamports: u.lamports,
      }));
    } catch (error) {
      throw this.deps.mapError(error, null, solver);
    }
  }
}
