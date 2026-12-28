/**
 * "What a closed account no longer tells" (spec 8 "Devnet"): for each
 * Submission this browser reads or makes, its sequence number, the bounty's
 * `created_slot` and the latest slot at which it was seen; and the payout of a
 * claim sent from this browser that landed. Per solver and bounty, under the
 * network's own prefix, in `localStorage` with a memory fallback. A record of
 * a later bounty instance at the same address replaces the earlier one. A
 * `created_slot` of 0 means the instance is not known yet (a commit made
 * before the bounty was read); it matches any instance, and the first known
 * one takes its place.
 */

import type { Address } from "@solana/kit";

/** The prefix of the records' `localStorage` keys; the solver's address follows. */
export const SUBMISSION_RECORD_PREFIX = "sudoku-bounty/devnet/submissions/v1/";

/** A claim sent from this browser that landed. */
export interface PaidRecord {
  readonly amount: bigint;
  readonly slot: number | null;
  readonly signature: string | null;
}

/** What this browser knows of one Submission. */
export interface SubmissionRecord {
  readonly bounty: Address;
  readonly seq: number | null;
  /** 0 when not known yet. */
  readonly createdSlot: bigint;
  /** The latest slot at which the Submission was seen; "gone" is decided only on an answer at or after it. */
  readonly seenSlot: bigint;
  readonly paid: PaidRecord | null;
}

interface Serialized {
  readonly seq: number | null;
  readonly createdSlot: string;
  readonly seenSlot: string;
  readonly paid: { amount: string; slot: number | null; signature: string | null } | null;
}

type Book = Record<string, Serialized>;

/** Two `created_slot`s name one instance; 0, not known, matches any. */
function sameInstance(a: bigint, b: bigint): boolean {
  return a === b || a === 0n || b === 0n;
}

function toRecord(bounty: string, value: Serialized): SubmissionRecord | null {
  try {
    return {
      bounty: bounty as Address,
      seq: typeof value.seq === "number" ? value.seq : null,
      createdSlot: BigInt(value.createdSlot),
      seenSlot: BigInt(value.seenSlot),
      paid: value.paid
        ? {
            amount: BigInt(value.paid.amount),
            slot: value.paid.slot ?? null,
            signature: value.paid.signature ?? null,
          }
        : null,
    };
  } catch {
    return null;
  }
}

function serialize(record: SubmissionRecord): Serialized {
  return {
    seq: record.seq,
    createdSlot: record.createdSlot.toString(),
    seenSlot: record.seenSlot.toString(),
    paid: record.paid
      ? {
          amount: record.paid.amount.toString(),
          slot: record.paid.slot,
          signature: record.paid.signature,
        }
      : null,
  };
}

/** The records of this browser. */
export class SubmissionRecords {
  /** Books the browser refused to store, by solver. */
  private readonly memory = new Map<Address, Book>();
  private readonly storage: Storage | null;

  constructor(storage: Storage | null) {
    this.storage = storage;
  }

  private book(solver: Address): Book {
    const kept = this.memory.get(solver);
    if (kept) return kept;
    if (this.storage === null) return {};
    try {
      const text = this.storage.getItem(SUBMISSION_RECORD_PREFIX + solver);
      const value: unknown = text === null ? {} : JSON.parse(text);
      return value !== null && typeof value === "object" ? (value as Book) : {};
    } catch {
      return {};
    }
  }

  private write(solver: Address, book: Book): void {
    if (this.storage !== null) {
      try {
        this.storage.setItem(SUBMISSION_RECORD_PREFIX + solver, JSON.stringify(book));
        this.memory.delete(solver);
        return;
      } catch {
        // Refused: kept in memory below.
      }
    }
    this.memory.set(solver, book);
  }

  /** The solver's record on `bounty`, or null. */
  get(solver: Address, bounty: Address): SubmissionRecord | null {
    const value = this.book(solver)[bounty];
    return value ? toRecord(bounty, value) : null;
  }

  /** Every record of the solver. */
  list(solver: Address): SubmissionRecord[] {
    return Object.entries(this.book(solver)).flatMap(([bounty, value]) => {
      const record = toRecord(bounty, value);
      return record ? [record] : [];
    });
  }

  private update(
    solver: Address,
    bounty: Address,
    change: (current: SubmissionRecord | null) => SubmissionRecord,
  ): void {
    const book = { ...this.book(solver) };
    const current = book[bounty] ? toRecord(bounty, book[bounty]) : null;
    book[bounty] = serialize(change(current));
    this.write(solver, book);
  }

  /** The Submission was seen at `slot` with `seq` on the bounty instance of `createdSlot` (0: not known). */
  seen(solver: Address, bounty: Address, createdSlot: bigint, seq: number, slot: bigint): void {
    this.update(solver, bounty, (current) => {
      if (current && createdSlot !== 0n && current.createdSlot > createdSlot) return current;
      const same = current !== null && sameInstance(current.createdSlot, createdSlot);
      return {
        bounty,
        seq,
        createdSlot: createdSlot === 0n && same ? current.createdSlot : createdSlot,
        seenSlot: same && current.seenSlot > slot ? current.seenSlot : slot,
        paid: same ? current.paid : null,
      };
    });
  }

  /** A claim for the solver sent from this browser landed. */
  paid(
    solver: Address,
    bounty: Address,
    createdSlot: bigint | null,
    seq: number | null,
    paid: PaidRecord,
  ): void {
    this.update(solver, bounty, (current) => {
      const instance = createdSlot ?? current?.createdSlot ?? 0n;
      const same = current !== null && sameInstance(current.createdSlot, instance);
      const slot = paid.slot === null ? 0n : BigInt(paid.slot);
      return {
        bounty,
        seq: seq ?? (same ? current.seq : null),
        createdSlot: instance === 0n && same ? current.createdSlot : instance,
        seenSlot: same && current.seenSlot > slot ? current.seenSlot : slot,
        paid,
      };
    });
  }
}
