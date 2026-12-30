/**
 * "One deposit per create" (spec 8 "Devnet"): the `id` of a create, recorded
 * in this browser with the creator and the bounty's address before the wallet
 * is asked to sign. While a record is left, every create of that creator uses
 * its `id`, so that at most one of them can hold a deposit (7.2).
 *
 * The record goes only when the person is told that a Bounty is at its
 * address: `createBounty` resolved, or a later `createBounty` ended with
 * "bounty-exists". No read, listing or status removes it, since those run in
 * the background, and no failure does. A record the browser refuses to store,
 * or that does not read back, is kept in the memory of the page's session
 * (`defaultSession`), which outlives a gateway, and `put` says so.
 */

import type { Address } from "@solana/kit";
import { markMemoryHeld } from "../../lib/memoryHeld.ts";
import type { SolutionStorageKind } from "../types.ts";

/** The prefix of the records' `localStorage` keys; the creator's address follows. */
export const CREATE_RECORD_PREFIX = "sudoku-bounty/devnet/create/v1/";

/** One creator's recorded create. */
export interface CreateRecord {
  readonly creator: Address;
  readonly id: bigint;
  readonly bounty: Address;
}

interface Serialized {
  readonly id: string;
  readonly bounty: string;
}

function parse(creator: Address, text: string | null): CreateRecord | null {
  if (text === null) return null;
  try {
    const value = JSON.parse(text) as Partial<Serialized>;
    if (typeof value.id !== "string" || typeof value.bounty !== "string") return null;
    return { creator, id: BigInt(value.id), bounty: value.bounty as Address };
  } catch {
    return null;
  }
}

/** The records of this browser, in `localStorage` with a memory fallback. */
export class CreateRecords {
  private readonly memory = new Map<Address, CreateRecord>();
  private readonly storage: Storage | null;

  constructor(storage: Storage | null) {
    this.storage = storage;
  }

  private key(creator: Address): string {
    return CREATE_RECORD_PREFIX + creator;
  }

  private read(creator: Address): CreateRecord | null {
    if (this.storage === null) return null;
    try {
      return parse(creator, this.storage.getItem(this.key(creator)));
    } catch {
      return null;
    }
  }

  /** The creator's record and where it is kept, or null. */
  get(
    creator: Address,
  ): { readonly record: CreateRecord; readonly storage: SolutionStorageKind } | null {
    const kept = this.memory.get(creator);
    if (kept) return { record: kept, storage: "memory" };
    const stored = this.read(creator);
    return stored ? { record: stored, storage: "local-storage" } : null;
  }

  /**
   * Records a create. Says where the record is kept: "local-storage" when it
   * was written and reads back the same, else "memory".
   */
  put(record: CreateRecord): SolutionStorageKind {
    const text = JSON.stringify({ id: record.id.toString(), bounty: record.bounty });
    if (this.storage !== null) {
      try {
        this.storage.setItem(this.key(record.creator), text);
        const back = this.read(record.creator);
        if (back && back.id === record.id && back.bounty === record.bounty) {
          this.memory.delete(record.creator);
          return "local-storage";
        }
      } catch {
        // Refused: kept in memory below.
      }
    }
    this.memory.set(record.creator, record);
    // A reload would lose it, and with it the protection against a second deposit (spec 8).
    markMemoryHeld();
    return "memory";
  }

  /** The person was told that a Bounty is at `bounty`: the creator's record for it goes. */
  remove(creator: Address, bounty: Address): void {
    if (this.memory.get(creator)?.bounty === bounty) this.memory.delete(creator);
    if (this.read(creator)?.bounty === bounty) {
      try {
        this.storage?.removeItem(this.key(creator));
      } catch {
        // It stays, which is the safe side: the next create looks at the address first.
      }
    }
  }
}
