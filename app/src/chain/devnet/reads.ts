/**
 * The devnet gateway's reads (spec 8 "Refreshing", "Where the data comes
 * from"). A solver's reads are in `solver-reads.ts`, the cache's pieces in
 * `read-cache.ts`.
 *
 * One shared read of the program's open bounties (`listBounties`, a
 * `getProgramAccounts` and the clock) serves every list, the same-board
 * warning and, while it is fresh, every bounty page:
 * - concurrent callers share one request, and a refresh does not start while
 *   another runs;
 * - it is fresh for 20 seconds, and read again sooner after an action of this
 *   gateway ends or when the chain's clock crosses a deadline of a bounty in
 *   it (once per crossing and read);
 * - while something listens to changes and the page is visible, it is read
 *   every 20 seconds, and the listeners hear only of bounties that changed;
 * - after an answer that limits the request rate, no read starts before the
 *   time it names, or for 10 seconds; a read that cannot start fails, so a
 *   screen keeps what it shows and says that it is not up to date.
 * Winners' solvers are read only for one bounty's page: the unpaid winners'
 * Submissions in commit-reveal, the winner records in proof mode (spec 8
 * "Where the data comes from").
 *
 * Slots: once an action of this gateway landed on a bounty at a slot, every
 * later read of that bounty, of its solvers and of the lists is answered at or
 * after that slot (`DevnetSession.readerAt`), so a lagging node of the
 * endpoint cannot show the state before it. A read is never asked below the
 * slot of the answer kept for the same thing, a kept answer never gives way to
 * one at a lower slot, and of two answers the one at the higher slot is given.
 *
 * Reads and actions: a read takes the `invalidate` count when it starts, and
 * its answer serves only while that count holds. A read running from before
 * an action is not handed to a caller after it: that caller waits for it to
 * end and then reads again, so no two reads of one thing run at once.
 *
 * No read removes a create record (spec 8 "One deposit per create").
 */

import type { Address } from "@solana/kit";
import { InvalidAccountError, type BountyStatus as SdkStatus } from "@sudoku-bounty/sdk";
import { ChainError } from "../errors.ts";
import type { BountyFilter, ExternalChange } from "../gateway.ts";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "../program.ts";
import {
  type Asset,
  assetKindOf,
  type BountyView,
  type ChainClock,
  type ProofUploadAccount,
  SOL,
  type SolverStatus,
} from "../types.ts";
import { type Kept, keep, type Listing, later, REFRESH_MS, Runs, usable } from "./read-cache.ts";
import type { DevnetSession } from "./session.ts";
import { SolverReads } from "./solver-reads.ts";
import type { Tokens } from "./tokens.ts";
import {
  sameBoardInCommit,
  statusClock,
  toBountyStatus,
  toBountyView,
  type UnpaidWinner,
  unreadableMint,
  winnerEntries,
} from "./views.ts";

export { REFRESH_MS } from "./read-cache.ts";

/** The pause after a rate-limited answer that names none. */
export const RATE_LIMIT_PAUSE_MS = 10_000;

/** What the reads need from the gateway. */
export interface ReadsDeps {
  readonly session: DevnetSession;
  readonly tokens: Tokens;
  /** Resolves once the endpoint is devnet; rejects with a `ChainError` otherwise. */
  gate(): Promise<void>;
  /** The gateway's clock, for the finalized reading. */
  clock(): Promise<ChainClock>;
  /** A read's error as a `ChainError`. */
  mapError(error: unknown, bounty: Address | null, solver: Address | null): ChainError;
  /** Tells `subscribeChanges` listeners. */
  emitChange(change: ExternalChange): void;
  /** Whether a refresh may run by itself: something listens and the page is visible. */
  shouldPoll(): boolean;
}

function sameState(a: SdkStatus, b: SdkStatus): boolean {
  const x = a.account;
  const y = b.account;
  return (
    x.commitCount === y.commitCount &&
    x.winnersLen === y.winnersLen &&
    x.claimed === y.claimed &&
    x.refunded === y.refunded &&
    x.createdSlot === y.createdSlot &&
    x.winners.join() === y.winners.join()
  );
}

/** The shared, cached reads of one devnet gateway. */
export class DevnetReads {
  private listing: Listing | null = null;
  private readonly listingRuns = new Runs<Listing>();
  private blockedUntil = 0;
  /** When the last listing read started, in ms since the epoch; 0 before the first. */
  private listingStartedAt = 0;
  /** The slot at which an action of this gateway last landed, by bounty. */
  private readonly landed = new Map<Address, bigint>();
  private readonly statuses = new Map<string, Kept<SdkStatus>>();
  private readonly statusRuns = new Runs<SdkStatus | null>();
  private readonly winners = new Map<string, Kept<UnpaidWinner[]>>();
  private readonly winnerRuns = new Runs<UnpaidWinner[]>();
  private readonly recordWinners = new Map<string, Kept<Address[]>>();
  private readonly recordRuns = new Runs<Address[]>();
  private readonly solverReads: SolverReads;
  /** The deadlines last seen crossed, by bounty, deadline and the clock of the read: each invalidates once. */
  private crossings = new Set<string>();
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private epoch = 0;
  private readonly offRate: () => void;
  private readonly deps: ReadsDeps;

  constructor(deps: ReadsDeps) {
    this.deps = deps;
    this.offRate = deps.session.onRateLimited((ms) => this.rateLimited(ms));
    this.solverReads = new SolverReads({
      deps,
      epoch: () => this.epoch,
      floorOf: (bounty) => this.floorOf(bounty),
      globalFloor: () => this.globalFloor(),
      assertNotBlocked: () => this.assertNotBlocked(),
      getListing: () => this.getListing(),
      keepStatus: (status, slot, epoch, at) => this.keepStatus(status, slot, epoch, at),
    });
  }

  /** An answer limited the request rate: no read starts before the pause it named, or 10 seconds. */
  rateLimited(retryAfterMs: number | null): void {
    const until = Date.now() + (retryAfterMs ?? RATE_LIMIT_PAUSE_MS);
    if (until > this.blockedUntil) this.blockedUntil = until;
  }

  /** An action of this gateway landed on `bounty` at `slot`: every later read of it is at or after that slot. */
  noteLanded(bounty: Address, slot: bigint): void {
    if (slot > (this.landed.get(bounty) ?? 0n)) this.landed.set(bounty, slot);
  }

  /** Everything is read again on the next call: after an action of this gateway, or a deadline. */
  invalidate(): void {
    this.epoch++;
  }

  /** The bounty as last read, fresh or not, without a request. */
  peek(bounty: Address): SdkStatus | null {
    return this.listing?.byAddress.get(bounty) ?? this.statuses.get(bounty)?.value ?? null;
  }

  /** Whether the solver's last read status says a reveal now also claims. */
  peekAlsoClaims(bounty: Address, solver: Address): boolean {
    return this.solverReads.peekAlsoClaims(bounty, solver);
  }

  /**
   * Reads again when the clock crossed a deadline of a bounty that was read:
   * once for each deadline and read, so a kept status that is not read again
   * (a closed bounty) does not invalidate on every tick.
   */
  onClock(clock: ChainClock): void {
    const crossed = new Set<string>();
    const note = (s: SdkStatus) => {
      const read = s.clock.now;
      const { commitDeadline, revealOpens, revealDeadline } = s.deadlines;
      for (const at of [commitDeadline, revealOpens, revealDeadline]) {
        if (at === null) continue;
        if (read < at && at <= clock.unixTimestamp) crossed.add(`${s.bounty}/${at}/${read}`);
      }
    };
    for (const status of this.listing?.statuses ?? []) note(status);
    for (const kept of this.statuses.values()) note(kept.value);
    const fresh = [...crossed].some((key) => !this.crossings.has(key));
    this.crossings = crossed;
    if (fresh) this.invalidate();
  }

  /** The slot reads of `bounty` must be at or after. */
  private floorOf(bounty: Address): bigint {
    return this.landed.get(bounty) ?? 0n;
  }

  /** The slot every list must be at or after: the latest landing of this gateway. */
  private globalFloor(): bigint {
    let floor = 0n;
    for (const slot of this.landed.values()) floor = later(floor, slot);
    return floor;
  }

  private assertNotBlocked(): void {
    if (Date.now() < this.blockedUntil) {
      throw new ChainError({
        kind: "network",
        reason: "rate-limited",
        raw: `The endpoint limited the request rate; no read starts before ${new Date(this.blockedUntil).toISOString()}.`,
        txId: null,
        mayHaveLanded: false,
      });
    }
  }

  // ---------------------------------------------------------------- the shared listing

  /** The open bounties, fresh or read now; `force` reads now unless a read of this count runs. */
  getListing(force = false): Promise<Listing> {
    const listing = this.listing;
    if (
      !force &&
      listing &&
      listing.epoch === this.epoch &&
      Date.now() - listing.at < REFRESH_MS &&
      listing.slot >= this.globalFloor()
    ) {
      return Promise.resolve(listing);
    }
    try {
      this.assertNotBlocked();
    } catch (error) {
      return Promise.reject(error);
    }
    return this.listingRuns.run("listing", this.epoch, () => this.readListing());
  }

  private async readListing(): Promise<Listing> {
    const epoch = this.epoch;
    const at = Date.now();
    // Never below a landing of this gateway, nor below the listing kept now.
    const floor = later(this.globalFloor(), this.listing?.slot ?? 0n);
    this.listingStartedAt = at;
    await this.deps.gate();
    let read: Awaited<ReturnType<DevnetSession["listBountiesAt"]>>;
    try {
      read = await this.deps.session.listBountiesAt({}, floor);
    } catch (error) {
      throw this.deps.mapError(error, null, null);
    }
    const previous = this.listing;
    // Listing reads run one at a time from at least the slot kept, so this holds; never replace a newer one.
    if (previous && previous.slot > read.slot) return previous;
    const next: Listing = {
      at,
      epoch,
      slot: read.slot,
      statuses: read.statuses,
      byAddress: new Map(read.statuses.map((s) => [s.bounty, s])),
    };
    this.listing = next;
    if (previous) {
      const changed = new Set<Address>();
      for (const status of next.statuses) {
        const before = previous.byAddress.get(status.bounty);
        if (!before || !sameState(before, status)) changed.add(status.bounty);
      }
      for (const address of previous.byAddress.keys()) {
        if (!next.byAddress.has(address)) changed.add(address);
      }
      if (changed.size > 0) this.deps.emitChange({ source: "poll", accounts: [...changed] });
    }
    return next;
  }

  // ---------------------------------------------------------------- polling

  /** Starts or stops the 20-second refresh by what `shouldPoll` says now. */
  updatePolling(): void {
    if (!this.deps.shouldPoll()) {
      if (this.pollTimer !== null) clearTimeout(this.pollTimer);
      this.pollTimer = null;
      return;
    }
    if (this.pollTimer !== null) return;
    // Timed from the last read that started, failed or not: a failing read is
    // not repeated at once. Before any read there is nothing to compare with,
    // and the screen that listens reads at once itself.
    const age = this.listingStartedAt === 0 ? 0 : Date.now() - this.listingStartedAt;
    const wait = Math.max(0, REFRESH_MS - age, this.blockedUntil - Date.now());
    this.pollTimer = setTimeout(() => {
      this.pollTimer = null;
      if (!this.deps.shouldPoll()) return;
      // A screen read in the meantime: the refresh counts from that read.
      if (Date.now() - this.listingStartedAt < REFRESH_MS) {
        this.updatePolling();
        return;
      }
      const again = () => this.updatePolling();
      this.getListing(true).then(again, again);
    }, wait);
  }

  dispose(): void {
    if (this.pollTimer !== null) clearTimeout(this.pollTimer);
    this.pollTimer = null;
    this.offRate();
  }

  // ---------------------------------------------------------------- pieces

  private async assetOf(status: SdkStatus): Promise<Asset> {
    const account = status.account;
    if (account.asset === 0) return SOL;
    let asset: Asset | null;
    try {
      asset = await this.deps.tokens.get(account.mint);
    } catch (error) {
      throw this.deps.mapError(error, account.address, null);
    }
    return (
      asset ??
      unreadableMint(account, account.asset === 1 ? TOKEN_PROGRAM_ID : TOKEN_2022_PROGRAM_ID)
    );
  }

  /** The kept status of `status`'s bounty when it is at a higher slot than `slot`, else `status`. */
  private newest(status: SdkStatus, slot: bigint): SdkStatus {
    const kept = this.statuses.get(status.bounty);
    return kept && kept.slot > slot ? kept.value : status;
  }

  /** The bounty's status without a solver, or null when nothing of this program is at the address. */
  private async status(bounty: Address): Promise<SdkStatus | null> {
    const floor = this.floorOf(bounty);
    const listing = await this.getListing();
    const kept = this.statuses.get(bounty);
    if (listing.slot >= floor) {
      // The newer of the listing and the bounty's own read is given.
      if (kept && kept.slot > listing.slot) return kept.value;
      const listed = listing.byAddress.get(bounty);
      if (listed) return listed;
    } else if (usable(kept, this.epoch, floor)) {
      return kept.value;
    }
    return this.statusRuns.run(bounty, this.epoch, () => this.readStatus(bounty));
  }

  private async readStatus(bounty: Address): Promise<SdkStatus | null> {
    const epoch = this.epoch;
    const at = Date.now();
    // Never below a landing of this gateway, nor below the status kept now.
    const floor = later(this.floorOf(bounty), this.statuses.get(bounty)?.slot ?? 0n);
    this.assertNotBlocked();
    let status: SdkStatus;
    try {
      status = await this.deps.session.reader.getStatus(
        bounty,
        floor > 0n ? { minContextSlot: floor } : {},
      );
    } catch (error) {
      // Absent only when no account of the program is there (5.3 "Existence");
      // a wrong version, size or kind is an error, never absence (REVIEW 2).
      if (
        error instanceof InvalidAccountError &&
        error.address === bounty &&
        (error.reason === "not-found" || error.reason === "wrong-owner")
      ) {
        return null;
      }
      throw this.deps.mapError(error, bounty, null);
    }
    return this.keepStatus(status, status.contextSlot ?? floor, epoch, at);
  }

  /** Keeps a status read at `slot`, without its solver. Returns the status to give: the kept one when it is newer. */
  private keepStatus(status: SdkStatus, slot: bigint, epoch: number, at: number): SdkStatus {
    const { solver: _solver, ...plain } = status;
    return keep(this.statuses, status.bounty, { at, epoch, slot, value: plain }).value;
  }

  private async unpaidWinners(status: SdkStatus): Promise<UnpaidWinner[]> {
    if (status.mode === "proof" || status.unpaidWinners === 0) return [];
    const bounty = status.bounty;
    const kept = this.winners.get(bounty);
    if (usable(kept, this.epoch, this.floorOf(bounty))) return kept.value;
    return this.winnerRuns.run(bounty, this.epoch, async () => {
      const epoch = this.epoch;
      const at = Date.now();
      const floor = later(this.floorOf(bounty), this.winners.get(bounty)?.slot ?? 0n);
      this.assertNotBlocked();
      try {
        const listed = await this.deps.session.readerAt(floor).listSubmissions({
          bounty,
          winnersOnly: true,
        });
        const value = listed.map((l) => ({
          seq: l.submission.seq,
          solver: l.submission.solver,
          claimableNow: l.claimableNow,
        }));
        return keep(this.winners, bounty, { at, epoch, slot: floor, value }).value;
      } catch (error) {
        throw this.deps.mapError(error, bounty, null);
      }
    });
  }

  /** The wallets of a proof-mode bounty's winner records of this instance, read for its page. */
  private async proofWinners(status: SdkStatus): Promise<Address[] | null> {
    if (status.mode !== "proof") return null;
    if (status.winnersLen === 0) return [];
    const bounty = status.bounty;
    const kept = this.recordWinners.get(bounty);
    if (usable(kept, this.epoch, this.floorOf(bounty)) && kept.value.length === status.winnersLen)
      return kept.value;
    return this.recordRuns.run(bounty, this.epoch, async () => {
      const epoch = this.epoch;
      const at = Date.now();
      const floor = later(this.floorOf(bounty), this.recordWinners.get(bounty)?.slot ?? 0n);
      this.assertNotBlocked();
      try {
        const listed = await this.deps.session.readerAt(floor).listWinnerRecords({ bounty });
        const value = listed.map((l) => l.record.solver);
        return keep(this.recordWinners, bounty, { at, epoch, slot: floor, value }).value;
      } catch (error) {
        throw this.deps.mapError(error, bounty, null);
      }
    });
  }

  private async view(
    status: SdkStatus,
    listing: Listing,
    unpaid: readonly UnpaidWinner[] | null,
    records: readonly Address[] | null = null,
  ): Promise<BountyView> {
    const [asset, base] = await Promise.all([this.assetOf(status), this.deps.clock()]);
    const at = listing.byAddress.get(status.bounty) === status ? listing.at : Date.now();
    const shown = toBountyStatus(
      status,
      asset,
      statusClock(status, base, at),
      sameBoardInCommit(status.account, listing.statuses),
    );
    return toBountyView(shown, status.account, winnerEntries(status, unpaid, records));
  }

  // ---------------------------------------------------------------- what the gateway offers

  async getBounty(bounty: Address): Promise<BountyView | null> {
    await this.deps.gate();
    const listing = await this.getListing();
    const status = await this.status(bounty);
    if (status === null) return null;
    const [unpaid, records] = await Promise.all([
      this.unpaidWinners(status),
      this.proofWinners(status),
    ]);
    return this.view(status, listing, unpaid, records);
  }

  async listBounties(filter: BountyFilter = {}): Promise<readonly BountyView[]> {
    await this.deps.gate();
    const listing = await this.getListing();
    let statuses: readonly SdkStatus[] = listing.statuses.map((s) => this.newest(s, listing.slot));
    if (filter.solver !== undefined) {
      this.assertNotBlocked();
      const epoch = this.epoch;
      const at = Date.now();
      let read: Awaited<ReturnType<DevnetSession["listBountiesAt"]>>;
      try {
        read = await this.deps.session.listBountiesAt(
          { solver: filter.solver },
          this.globalFloor(),
        );
      } catch (error) {
        throw this.deps.mapError(error, null, filter.solver);
      }
      statuses = read.statuses.map((s) => this.keepStatus(s, read.slot, epoch, at));
    }
    const phases = filter.phase === undefined ? null : ([] as string[]).concat(filter.phase);
    const wanted = statuses.filter((s) => {
      const a = s.account;
      if (filter.mode !== undefined && a.mode !== filter.mode) return false;
      if (filter.creator !== undefined && a.creator !== filter.creator) return false;
      if (filter.boxSide !== undefined && a.boxSide !== filter.boxSide) return false;
      if (
        filter.asset !== undefined &&
        filter.asset !== assetKindOf(a.asset) &&
        filter.asset !== a.mint
      ) {
        return false;
      }
      return phases === null || phases.includes(s.phase);
    });
    return Promise.all(wanted.map((s) => this.view(s, listing, null)));
  }

  async getSolverStatus(bounty: Address, solver: Address): Promise<SolverStatus | null> {
    return this.solverReads.getSolverStatus(bounty, solver);
  }

  /** Bounties with a Submission of the solver, and those this browser recorded one on, gone ones included. */
  async listSolverStatuses(solver: Address): Promise<readonly SolverStatus[]> {
    return this.solverReads.listSolverStatuses(solver);
  }

  async listProofUploads(solver: Address): Promise<readonly ProofUploadAccount[]> {
    return this.solverReads.listProofUploads(solver);
  }
}
