/**
 * The solver status' view of the stored solution (spec 7.2 "Solution
 * storage", 8 warnings): the solution counts as stored only while a reveal is
 * still due and the entry's commitment equals the one on chain. The warnings
 * name where it is kept and say when it cannot reveal.
 */

import type { Address } from "@solana/kit";
import { getAddressDecoder } from "@solana/kit";
import { describe, expect, it } from "vitest";
import {
  type BountyAccount,
  type ChainClock,
  computeSolverStatus,
  REVEAL_GAP,
  type SolutionStorageKind,
  type SolverStatus,
  type SubmissionAccount,
  toHex,
} from "../../src/chain/index.ts";

function addr(seed: number): Address {
  const bytes = new Uint8Array(32);
  bytes[0] = seed;
  return getAddressDecoder().decode(bytes);
}
const BOUNTY = addr(1);
const SOLVER = addr(2);
const CREATOR = addr(3);
const ZERO = getAddressDecoder().decode(new Uint8Array(32));

const COMMIT_DEADLINE = 10_000;
const OPENS = COMMIT_DEADLINE + REVEAL_GAP;
const REVEAL_DEADLINE = OPENS + 3_600;
const COMMITMENT = new Uint8Array(32).fill(0xab);

function bounty(over: Partial<BountyAccount> = {}): BountyAccount {
  return {
    address: BOUNTY,
    discriminator: 1,
    version: 1,
    bump: 255,
    asset: 0,
    boxSide: 2,
    maxWinners: 2,
    winnersLen: 0,
    claimed: 0,
    refunded: false,
    mode: 0,
    schemes: 0,
    creator: CREATOR,
    mint: ZERO,
    vault: ZERO,
    id: 1n,
    prizePerWinner: 1_000n,
    createdSlot: 50,
    commitDeadline: COMMIT_DEADLINE,
    revealDeadline: REVEAL_DEADLINE,
    commitCount: 1,
    winners: [],
    cells: new Uint8Array(16),
    ...over,
  } as BountyAccount;
}

function submission(over: Partial<SubmissionAccount> = {}): SubmissionAccount {
  return {
    address: addr(9),
    discriminator: 2,
    version: 1,
    bump: 255,
    state: 1,
    bounty: BOUNTY,
    solver: SOLVER,
    commitment: COMMITMENT,
    seq: 0,
    bountyCreatedSlot: 50,
    ...over,
  };
}

function clockAt(unix: number): ChainClock {
  return { unixTimestamp: unix, finalizedUnixTimestamp: unix } as unknown as ChainClock;
}

function status(
  now: number,
  stored: { commitment: string; storage: SolutionStorageKind } | null,
  over: {
    bounty?: Partial<BountyAccount>;
    submission?: Partial<SubmissionAccount> | null;
    accountOpen?: boolean;
  } = {},
): SolverStatus {
  return computeSolverStatus({
    bountyAddress: BOUNTY,
    solver: SOLVER,
    bounty: bounty(over.bounty),
    accountOpen: over.accountOpen ?? true,
    submission: over.submission === null ? null : submission(over.submission),
    winnerRecord: null,
    paid: null,
    storedSolution: stored,
    clock: clockAt(now),
    sameBoardInCommit: [],
    simulated: true,
  });
}

const MATCHING = toHex(COMMITMENT);
const OTHER = toHex(new Uint8Array(32).fill(0x01));
const kinds = (s: SolverStatus) => s.warnings.map((w) => w.kind);

describe("solution stored: only while a reveal is due and the commitment matches", () => {
  it("is stored in local storage while the solver waits for reveals to open", () => {
    const s = status(COMMIT_DEADLINE + 1, { commitment: MATCHING, storage: "local-storage" });
    expect(s.nextAction.kind).toBe("wait");
    expect(s.solutionStored).toBe(true);
    expect(s.solutionStorage).toBe("local-storage");
    expect(kinds(s)).toEqual(["solution-stored-locally"]);
  });

  it("is stored while the reveal is next, and the commitment compares without case", () => {
    const s = status(OPENS, { commitment: MATCHING.toUpperCase(), storage: "local-storage" });
    expect(s.nextAction.kind).toBe("reveal");
    expect(s.solutionStored).toBe(true);
    expect(s.solutionStorage).toBe("local-storage");
  });

  it("held in memory adds the memory-only warning and says memory", () => {
    const s = status(OPENS, { commitment: MATCHING, storage: "memory" });
    expect(s.solutionStored).toBe(true);
    expect(s.solutionStorage).toBe("memory");
    expect(kinds(s)).toEqual(["solution-stored-locally", "solution-memory-only"]);
  });

  it("an entry for another commitment is not stored, and storage is null", () => {
    const s = status(COMMIT_DEADLINE - 1, { commitment: OTHER, storage: "local-storage" });
    expect(s.solutionStored).toBe(false);
    expect(s.solutionStorage).toBeNull();
    expect(kinds(s)).toEqual(["solution-mismatch"]);
  });

  it("the mismatch warning is only for the commit phase: at the commit deadline it is 'missing'", () => {
    const before = status(COMMIT_DEADLINE - 1, { commitment: OTHER, storage: "memory" });
    expect(kinds(before)).toContain("solution-mismatch");
    for (const now of [COMMIT_DEADLINE, OPENS, REVEAL_DEADLINE - 1]) {
      const s = status(now, { commitment: OTHER, storage: "memory" });
      expect(kinds(s), `at ${now}`).toEqual(["solution-missing"]);
      expect(s.solutionStored).toBe(false);
    }
  });

  it("no entry at all is 'missing', in every phase where a reveal is due", () => {
    for (const now of [COMMIT_DEADLINE - 1, OPENS, REVEAL_DEADLINE - 1]) {
      const s = status(now, null);
      expect(kinds(s), `at ${now}`).toEqual(["solution-missing"]);
      expect(s.solutionStored).toBe(false);
      expect(s.solutionStorage).toBeNull();
    }
  });

  it("is not stored once the reveal deadline has passed, whatever is kept", () => {
    const s = status(REVEAL_DEADLINE, { commitment: MATCHING, storage: "local-storage" });
    expect(s.outcome).toBe("missed");
    expect(s.solutionStored).toBe(false);
    expect(s.solutionStorage).toBeNull();
    expect(kinds(s)).toEqual([]);
  });

  it("is not stored once the unwon prizes were refunded", () => {
    const s = status(
      OPENS + 1,
      { commitment: MATCHING, storage: "local-storage" },
      { bounty: { refunded: true } },
    );
    expect(s.solutionStored).toBe(false);
    expect(kinds(s)).toEqual([]);
  });

  it("is not stored when the submission can no longer win", () => {
    const s = status(
      OPENS + 1,
      { commitment: MATCHING, storage: "local-storage" },
      {
        bounty: { winnersLen: 2, winners: [0, 1], maxWinners: 2 },
        submission: { seq: 5 },
      },
    );
    expect(s.nextAction).toEqual({ kind: "close-submission", reason: "cannot-win" });
    expect(s.solutionStored).toBe(false);
    expect(kinds(s)).toEqual([]);
  });

  it("is not stored once the submission is revealed (verified)", () => {
    const s = status(
      OPENS + 1,
      { commitment: MATCHING, storage: "local-storage" },
      { bounty: { winnersLen: 1, winners: [0] }, submission: { state: 2 } },
    );
    expect(s.solutionStored).toBe(false);
    expect(kinds(s)).toEqual([]);
  });

  it("is not stored for a submission of an earlier bounty at the same address", () => {
    const s = status(
      OPENS + 1,
      { commitment: MATCHING, storage: "local-storage" },
      { submission: { bountyCreatedSlot: 49 } },
    );
    expect(s.nextAction).toEqual({ kind: "close-submission", reason: "stale" });
    expect(s.solutionStored).toBe(false);
    expect(kinds(s)).toEqual([]);
  });

  it("with no submission, nothing is stored even if an entry exists", () => {
    const s = status(
      COMMIT_DEADLINE - 1,
      { commitment: MATCHING, storage: "local-storage" },
      { submission: null },
    );
    expect(s.solutionStored).toBe(false);
    expect(kinds(s)).toEqual([]);
  });
});
