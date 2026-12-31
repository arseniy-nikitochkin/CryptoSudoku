/**
 * What the devnet gateway keeps for the page's life: the SDK clients, the
 * solution store, the wrapped transport and the records of this browser.
 *
 * - One SDK client per signer address (spec 8 "Who acts"): the SDK keeps the
 *   pending and landed commits, and the solutions kept in memory only, per
 *   client. The client's `payer` and `identity` are one signer, bound just
 *   before an action is called. Every SDK action reads both synchronously
 *   when it starts and keeps them to its end, so a signer bound for a later
 *   action, the same address in another signer object, never reaches a
 *   running one.
 * - The solution store is the SDK's browser store under a prefix of its own,
 *   which cannot collide with the simulation's `sudoku-bounty/solution/v1|v2/`.
 * - The default session, over the configured endpoint, outlives a gateway: a
 *   network switch and back keeps the solutions held in memory, the pending
 *   commits and the records in memory, as the page's memory does.
 * - The signers' clients carry the provers of `provers.ts`, which load
 *   nothing before a proof starts (spec 8 "Proof mode").
 */

import { type Address, createClient, extendClient, type TransactionSigner } from "@solana/kit";
import {
  AbortedError,
  type AccountSnapshot,
  type BountyFilter,
  type BountyStatus,
  createBrowserSolutionStore,
  createMemorySolutionStore,
  createRpcTransport,
  DEFAULT_READ_TIMEOUT_MS,
  NetworkError,
  realScheduler,
  type Scheduler,
  type SolutionProver,
  type SolutionStore,
  type SudokuBountyApi,
  sudokuBounty,
  type Transport,
  WalletRequiredError,
  withRetries,
} from "@sudoku-bounty/sdk";
import { CreateRecords } from "./create-record.ts";
import { devnetProvers } from "./provers.ts";
import { getSdkRpc } from "./rpc.ts";
import { SubmissionRecords } from "./submission-record.ts";
import { atOrAfter, type ObservedTransport, observeTransport } from "./transport.ts";

/** The prefix of the devnet solution store's `localStorage` keys. */
export const DEVNET_SOLUTION_PREFIX = "sudoku-bounty/devnet/solution/";

/** Options of a session. */
export interface SessionOptions {
  /** The network as the SDK sees it, before the gateway's wrapping. Default: the RPC transport. */
  readonly transport?: Transport;
  readonly scheduler?: Scheduler;
  /** Where solutions and records are kept; null for memory only. Default `localStorage`. */
  readonly storage?: Storage | null;
  /** Default: the SDK's program address. */
  readonly programAddress?: Address;
  /** Resolves once the endpoint is confirmed as devnet; rejects otherwise. */
  readonly gate: () => Promise<void>;
  /** The provers of the signers' clients. Default: those of `provers.ts`, loaded on first use. */
  readonly provers?: readonly SolutionProver[];
}

/** A client and the signer bound to it. */
class Held {
  signer: TransactionSigner | null = null;
  api!: SudokuBountyApi;
}

function browserStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    // The browser refuses storage.
    return null;
  }
}

/** The SDK clients and the browser's records, for one transport. */
export class DevnetSession {
  readonly observed: ObservedTransport;
  readonly store: SolutionStore;
  readonly storage: Storage | null;
  readonly creates: CreateRecords;
  readonly submissions: SubmissionRecords;
  /** Reads with no signer: listings, statuses, assets, pruning. */
  readonly reader: SudokuBountyApi;
  readonly program: Address;

  private readonly scheduler: Scheduler;
  private readonly programOption: Address | undefined;
  private readonly provers: readonly SolutionProver[];
  private readonly clients = new Map<Address, Held>();
  /** Readers whose answers are at or after a slot, by that slot; the latest few are kept. */
  private readonly floored = new Map<bigint, SudokuBountyApi>();
  private readonly rateListeners = new Set<(retryAfterMs: number | null) => void>();

  constructor(options: SessionOptions) {
    const inner = options.transport ?? createRpcTransport(getSdkRpc());
    this.observed = observeTransport(
      inner,
      { rateLimited: (ms) => this.rateLimited(ms) },
      options.gate,
    );
    this.scheduler = options.scheduler ?? realScheduler;
    this.storage = options.storage === undefined ? browserStorage() : options.storage;
    this.store =
      this.storage === null
        ? createMemorySolutionStore()
        : createBrowserSolutionStore({ storage: this.storage, prefix: DEVNET_SOLUTION_PREFIX });
    this.creates = new CreateRecords(this.storage);
    this.submissions = new SubmissionRecords(this.storage);
    this.programOption = options.programAddress;
    this.provers = options.provers ?? devnetProvers();
    this.reader = this.client(null).api;
    this.program = this.reader.programAddress;
  }

  /** Hears reads the node refused for its rate limit. */
  onRateLimited(listener: (retryAfterMs: number | null) => void): () => void {
    this.rateListeners.add(listener);
    return () => {
      this.rateListeners.delete(listener);
    };
  }

  private rateLimited(retryAfterMs: number | null): void {
    for (const listener of [...this.rateListeners]) listener(retryAfterMs);
  }

  /**
   * A client with no signer whose every read is answered at or after `floor`,
   * for a read after a write of this page (spec 8 "Refreshing").
   */
  readerAt(floor: bigint): SudokuBountyApi {
    if (floor <= 0n) return this.reader;
    const known = this.floored.get(floor);
    if (known) return known;
    const api = this.readerOver(atOrAfter(this.observed.transport, floor));
    this.floored.set(floor, api);
    if (this.floored.size > 8) {
      const oldest = this.floored.keys().next().value;
      if (oldest !== undefined) this.floored.delete(oldest);
    }
    return api;
  }

  private readerOver(transport: Transport): SudokuBountyApi {
    return createClient().use(
      sudokuBounty({
        transport,
        scheduler: this.scheduler,
        store: this.store,
        ...(this.programOption ? { programAddress: this.programOption } : {}),
      }),
    ).sudokuBounty;
  }

  /**
   * `listBounties` answered at or after `floor`, with the slot it is at: the
   * lowest context slot of the account reads it was listed from, and never
   * below `floor`.
   */
  async listBountiesAt(
    filter: BountyFilter,
    floor: bigint,
  ): Promise<{ readonly statuses: BountyStatus[]; readonly slot: bigint }> {
    const base = floor > 0n ? atOrAfter(this.observed.transport, floor) : this.observed.transport;
    let slot: bigint | null = null;
    const note = <T extends { readonly contextSlot: bigint }>(read: T): T => {
      if (slot === null || read.contextSlot < slot) slot = read.contextSlot;
      return read;
    };
    // A client per listing: the slots it notes are of this listing's reads only.
    const tapped: Transport = {
      ...base,
      getAccount: async (...args) => note(await base.getAccount(...args)),
      getAccounts: async (addresses, options) =>
        addresses.length === 0
          ? base.getAccounts(addresses, options)
          : note(await base.getAccounts(addresses, options)),
      getProgramAccounts: async (...args) => note(await base.getProgramAccounts(...args)),
    };
    // Both modes; a mode the SDK does not know is left out (spec 8 "Where the data comes from").
    const statuses = await this.readerOver(tapped).listBounties(filter);
    const read: bigint = slot ?? floor;
    return { statuses, slot: read > floor ? read : floor };
  }

  /**
   * The accounts at `addresses` in one answer, at confirmed commitment and at or
   * after `floor`, repeated like the SDK's reads.
   *
   * @throws NetworkError when no answer comes within the SDK's read limit.
   */
  async readTogether(
    addresses: readonly Address[],
    floor: bigint,
  ): Promise<{
    readonly value: readonly (AccountSnapshot | null)[];
    readonly contextSlot: bigint;
  }> {
    const transport = withRetries(this.observed.transport, {
      scheduler: this.scheduler,
      timeoutMs: DEFAULT_READ_TIMEOUT_MS,
    });
    try {
      return await transport.getAccounts(
        addresses,
        floor > 0n
          ? { commitment: "confirmed", minContextSlot: floor }
          : { commitment: "confirmed" },
      );
    } catch (cause) {
      if (cause instanceof AbortedError) throw cause;
      throw new NetworkError(`Could not read ${addresses.length} accounts.`, { cause });
    }
  }

  private client(address: Address | null): Held {
    const known = address === null ? undefined : this.clients.get(address);
    if (known) return known;
    const held = new Held();
    const signer = (): TransactionSigner => {
      if (held.signer === null) throw new WalletRequiredError();
      return held.signer;
    };
    const client = createClient()
      .use((c) =>
        extendClient(c, {
          // One object for both: Kit refuses two signer objects with one address.
          get payer(): TransactionSigner {
            return signer();
          },
          get identity(): TransactionSigner {
            return signer();
          },
        }),
      )
      .use(
        sudokuBounty({
          transport: this.observed.transport,
          scheduler: this.scheduler,
          store: this.store,
          ...(address !== null ? { provers: [...this.provers] } : {}),
          ...(this.programOption ? { programAddress: this.programOption } : {}),
        }),
      );
    held.api = client.sudokuBounty;
    if (address !== null) this.clients.set(address, held);
    return held;
  }

  /** The client of `address`, for reads that count its solutions kept in memory. */
  clientFor(address: Address): SudokuBountyApi {
    return this.client(address).api;
  }

  /**
   * The client of `address` with `signer` as its payer and identity. Call it
   * right before the action, in the same synchronous step.
   */
  bind(address: Address, signer: TransactionSigner): SudokuBountyApi {
    const held = this.client(address);
    held.signer = signer;
    return held.api;
  }
}

let shared: DevnetSession | null = null;

/** The session over the configured endpoint, created on first use and kept for the page's life. */
export function defaultSession(gate: () => Promise<void>): DevnetSession {
  shared ??= new DevnetSession({ gate });
  return shared;
}
