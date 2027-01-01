// Decoding of the two account types, field by field, from bytes built by hand at
// the offsets of spec 5.1. Every field carries a value no other field carries, so
// two swapped fields, or a field read at the wrong offset or width, cannot pass.

import type { Address, EncodedAccount } from "@solana/kit";
import { describe, expect, test } from "vitest";
import {
  decodeBounty,
  decodeSubmission,
  fetchBounty,
  fetchSubmission,
  getBountyCodec,
  getBountyDecoder,
  getBountySize,
  getSubmissionDecoder,
  getSubmissionSize,
  decodeProofUpload,
  fetchProofUpload,
  getProofUploadDecoder,
  getProofUploadEncoder,
  getProofUploadCodec,
  PROOF_UPLOAD_DISCRIMINATOR,
  decodeWinnerRecord,
  fetchWinnerRecord,
  getWinnerRecordDecoder,
  getWinnerRecordEncoder,
  getWinnerRecordSize,
  WINNER_RECORD_DISCRIMINATOR,
  SUDOKU_BOUNTY_PROGRAM_ADDRESS,
} from "../src/generated/index.ts";
import { b58encode, i64le, u16le, u32le, u64le } from "./support/encoding.ts";
import { createWorld } from "./support/world.ts";

/** 32 distinct bytes, starting at `first`, so no two address fields share a byte pattern. */
function addressBytes(first: number): Uint8Array {
  return Uint8Array.from({ length: 32 }, (_, i) => (first + i * 3) & 0xff);
}

// The decoder does not validate, so version, refunded, mode and state hold values
// the program would never write, to keep every byte field distinct from the others.
// Values chosen per field. Where a field is wider than a byte it has bytes that
// differ from each other, so an endianness or width mistake shows.
const BOUNTY = {
  discriminator: 1,
  version: 17,
  bump: 253,
  asset: 2,
  boxSide: 4,
  maxWinners: 29,
  winnersLen: 11,
  claimed: 7,
  refunded: 5,
  mode: 3,
  scheme: 0x0a0b,
  creator: addressBytes(0x01),
  mint: addressBytes(0x51),
  vault: addressBytes(0xa1),
  id: 0xfedc_ba98_7654_3210n, // above 2**63
  prizePerWinner: 0x0123_4567_89ab_cdefn, // above 2**53
  createdSlot: 0x1122_3344_5566_7788n,
  commitDeadline: -1_234_567_890_123n, // negative i64
  revealDeadline: 0x7edc_ba98_7654_3210n, // positive i64 above 2**53
  commitCount: 0xdead_beef,
  winners: Array.from({ length: 32 }, (_, i) => 0x0123_4567 + i * 0x0765_4321),
  cells: Uint8Array.from({ length: 256 }, (_, i) => i),
};

const BOUNTY_OFFSETS = {
  discriminator: 0,
  version: 1,
  bump: 2,
  asset: 3,
  box_side: 4,
  max_winners: 5,
  winners_len: 6,
  claimed: 7,
  refunded: 8,
  mode: 9,
  scheme: 10,
  creator: 12,
  mint: 44,
  vault: 76,
  id: 108,
  prize_per_winner: 116,
  created_slot: 124,
  commit_deadline: 132,
  reveal_deadline: 140,
  commit_count: 148,
  winners: 152,
  cells: 280,
  end: 536,
};

function bountyBytes(): Uint8Array {
  const o = BOUNTY_OFFSETS;
  const data = new Uint8Array(o.end);
  data[o.discriminator] = BOUNTY.discriminator;
  data[o.version] = BOUNTY.version;
  data[o.bump] = BOUNTY.bump;
  data[o.asset] = BOUNTY.asset;
  data[o.box_side] = BOUNTY.boxSide;
  data[o.max_winners] = BOUNTY.maxWinners;
  data[o.winners_len] = BOUNTY.winnersLen;
  data[o.claimed] = BOUNTY.claimed;
  data[o.refunded] = BOUNTY.refunded;
  data[o.mode] = BOUNTY.mode;
  data.set(u16le(BOUNTY.scheme), o.scheme);
  data.set(BOUNTY.creator, o.creator);
  data.set(BOUNTY.mint, o.mint);
  data.set(BOUNTY.vault, o.vault);
  data.set(u64le(BOUNTY.id), o.id);
  data.set(u64le(BOUNTY.prizePerWinner), o.prize_per_winner);
  data.set(u64le(BOUNTY.createdSlot), o.created_slot);
  data.set(i64le(BOUNTY.commitDeadline), o.commit_deadline);
  data.set(i64le(BOUNTY.revealDeadline), o.reveal_deadline);
  data.set(u32le(BOUNTY.commitCount), o.commit_count);
  BOUNTY.winners.forEach((w, i) => data.set(u32le(w), o.winners + 4 * i));
  data.set(BOUNTY.cells, o.cells);
  return data;
}

const SUBMISSION = {
  discriminator: 2,
  version: 19,
  bump: 254,
  state: 3,
  bounty: addressBytes(0x11),
  solver: addressBytes(0x61),
  commitment: Uint8Array.from({ length: 32 }, (_, i) => 0xf0 - i * 5),
  seq: 0xcafe_f00d,
  bountyCreatedSlot: 0x8877_6655_4433_2211n, // above 2**63
};

const SUBMISSION_OFFSETS = {
  discriminator: 0,
  version: 1,
  bump: 2,
  state: 3,
  bounty: 4,
  solver: 36,
  commitment: 68,
  seq: 100,
  bounty_created_slot: 104,
  end: 112,
};

function submissionBytes(): Uint8Array {
  const o = SUBMISSION_OFFSETS;
  const data = new Uint8Array(o.end);
  data[o.discriminator] = SUBMISSION.discriminator;
  data[o.version] = SUBMISSION.version;
  data[o.bump] = SUBMISSION.bump;
  data[o.state] = SUBMISSION.state;
  data.set(SUBMISSION.bounty, o.bounty);
  data.set(SUBMISSION.solver, o.solver);
  data.set(SUBMISSION.commitment, o.commitment);
  data.set(u32le(SUBMISSION.seq), o.seq);
  data.set(u64le(SUBMISSION.bountyCreatedSlot), o.bounty_created_slot);
  return data;
}

function encoded(address: string, data: Uint8Array): EncodedAccount {
  return {
    address: address as Address,
    data,
    executable: false,
    lamports: 1_000_000n as never,
    programAddress: SUDOKU_BOUNTY_PROGRAM_ADDRESS,
    space: BigInt(data.length),
  };
}

describe("Bounty", () => {
  test("the layout of spec 5.1 adds up to 536 bytes and the client agrees", () => {
    expect(BOUNTY_OFFSETS.end).toBe(536);
    expect(getBountySize()).toBe(536);
    // The offsets themselves follow from the field sizes of the table.
    const sizes = [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 32, 32, 32, 8, 8, 8, 8, 8, 4, 128, 256];
    expect(sizes.reduce((a, b) => a + b, 0)).toBe(536);
    expect(BOUNTY_OFFSETS.cells + 256).toBe(536);
    expect(BOUNTY_OFFSETS.winners + 128).toBe(BOUNTY_OFFSETS.cells);
  });

  test("every field decodes to the value placed at its offset", () => {
    const b = getBountyDecoder().decode(bountyBytes());
    expect(b.discriminator).toBe(1);
    expect(b.version).toBe(17);
    expect(b.bump).toBe(253);
    expect(b.asset).toBe(2);
    expect(b.boxSide).toBe(4);
    expect(b.maxWinners).toBe(29);
    expect(b.winnersLen).toBe(11);
    expect(b.claimed).toBe(7);
    expect(b.refunded).toBe(5);
    expect(b.mode).toBe(3);
    expect(b.scheme).toBe(0x0a0b);
    expect(b.creator).toBe(b58encode(BOUNTY.creator));
    expect(b.mint).toBe(b58encode(BOUNTY.mint));
    expect(b.vault).toBe(b58encode(BOUNTY.vault));
    expect(b.id).toBe(0xfedc_ba98_7654_3210n);
    expect(b.prizePerWinner).toBe(0x0123_4567_89ab_cdefn);
    expect(b.createdSlot).toBe(0x1122_3344_5566_7788n);
    expect(b.commitDeadline).toBe(-1_234_567_890_123n);
    expect(b.revealDeadline).toBe(0x7edc_ba98_7654_3210n);
    expect(b.commitCount).toBe(0xdead_beef);
    expect(b.winners).toEqual(BOUNTY.winners);
    expect(Array.from(b.cells)).toEqual(Array.from(BOUNTY.cells));
  });

  test("the values in the fixture are distinct, so a swap cannot pass", () => {
    const scalars = [
      BOUNTY.discriminator, BOUNTY.version, BOUNTY.bump, BOUNTY.asset,
      BOUNTY.boxSide, BOUNTY.maxWinners, BOUNTY.winnersLen, BOUNTY.claimed,
      BOUNTY.refunded, BOUNTY.mode,
    ];
    expect(new Set(scalars).size).toBe(scalars.length);
    const wide = [
      BOUNTY.id, BOUNTY.prizePerWinner, BOUNTY.createdSlot,
      BOUNTY.commitDeadline, BOUNTY.revealDeadline,
    ];
    expect(new Set(wide).size).toBe(wide.length);
    expect(new Set(BOUNTY.winners).size).toBe(32);
    expect(BOUNTY.id).toBeGreaterThan(2n ** 63n);
    expect(BOUNTY.prizePerWinner).toBeGreaterThan(2n ** 53n);
    expect(BOUNTY.commitDeadline).toBeLessThan(0n);
    expect(BOUNTY.revealDeadline).toBeGreaterThan(2n ** 53n);
    const addresses = [BOUNTY.creator, BOUNTY.mint, BOUNTY.vault].map(b58encode);
    expect(new Set(addresses).size).toBe(3);
  });

  test("decodeBounty on an encoded account gives the same fields and keeps the address", () => {
    const account = decodeBounty(encoded(b58encode(addressBytes(0x33)), bountyBytes()));
    expect(account.address).toBe(b58encode(addressBytes(0x33)));
    expect(account.data.commitDeadline).toBe(-1_234_567_890_123n);
    expect(account.data.revealDeadline).toBe(0x7edc_ba98_7654_3210n);
    expect(account.data.id).toBe(0xfedc_ba98_7654_3210n);
  });

  test("encoding the decoded value gives back the same 536 bytes", () => {
    const codec = getBountyCodec();
    const again = codec.encode(codec.decode(bountyBytes()));
    expect(Array.from(again)).toEqual(Array.from(bountyBytes()));
  });

  test("a field's bytes change only that field", () => {
    // Flip each field's first byte in turn: exactly the field at that offset changes.
    const reference = getBountyDecoder().decode(bountyBytes());
    for (const [name, offset] of Object.entries(BOUNTY_OFFSETS)) {
      if (name === "end") continue;
      const data = bountyBytes();
      data[offset] = (data[offset]! + 1) & 0xff;
      const changed = getBountyDecoder().decode(data) as Record<string, unknown>;
      const before = reference as Record<string, unknown>;
      const different = Object.keys(before).filter(
        (key) => JSON.stringify(before[key], bigintReplacer) !== JSON.stringify(changed[key], bigintReplacer),
      );
      expect(different, `offset ${offset} (${name})`).toHaveLength(1);
    }
  });

  test("a wrong length is refused", () => {
    expect(() => getBountyDecoder().decode(bountyBytes().subarray(0, 535))).toThrow();
  });

  test("an account the program wrote is read back through fetchBounty", async () => {
    const world = await createWorld();
    const address = b58encode(addressBytes(0x44)) as Address;
    world.svm.setAccount(encoded(address, bountyBytes()));
    const fetched = await fetchBounty(world.client.rpc, address);
    expect(fetched.data.id).toBe(0xfedc_ba98_7654_3210n);
    expect(fetched.data.commitDeadline).toBe(-1_234_567_890_123n);
    expect(fetched.data.winners).toEqual(BOUNTY.winners);
  });
});

describe("Submission", () => {
  test("the layout of spec 5.1 adds up to 112 bytes and the client agrees", () => {
    expect(SUBMISSION_OFFSETS.end).toBe(112);
    expect(getSubmissionSize()).toBe(112);
    expect([1, 1, 1, 1, 32, 32, 32, 4, 8].reduce((a, b) => a + b, 0)).toBe(112);
  });

  test("every field decodes to the value placed at its offset", () => {
    const s = getSubmissionDecoder().decode(submissionBytes());
    expect(s.discriminator).toBe(2);
    expect(s.version).toBe(19);
    expect(s.bump).toBe(254);
    expect(s.state).toBe(3);
    expect(s.bounty).toBe(b58encode(SUBMISSION.bounty));
    expect(s.solver).toBe(b58encode(SUBMISSION.solver));
    expect(Array.from(s.commitment)).toEqual(Array.from(SUBMISSION.commitment));
    expect(s.seq).toBe(0xcafe_f00d);
    expect(s.bountyCreatedSlot).toBe(0x8877_6655_4433_2211n);
  });

  test("bounty and solver differ, and no two scalar fields share a value", () => {
    expect(b58encode(SUBMISSION.bounty)).not.toBe(b58encode(SUBMISSION.solver));
    const scalars = [SUBMISSION.discriminator, SUBMISSION.version, SUBMISSION.bump, SUBMISSION.state];
    expect(new Set(scalars).size).toBe(4);
    expect(new Set(SUBMISSION.commitment).size).toBe(32);
  });

  test("decodeSubmission on an encoded account gives the same fields", () => {
    const account = decodeSubmission(encoded(b58encode(addressBytes(0x22)), submissionBytes()));
    expect(account.data.seq).toBe(0xcafe_f00d);
    expect(account.data.bountyCreatedSlot).toBe(0x8877_6655_4433_2211n);
  });

  test("a field's bytes change only that field", () => {
    const reference = getSubmissionDecoder().decode(submissionBytes()) as Record<string, unknown>;
    for (const [name, offset] of Object.entries(SUBMISSION_OFFSETS)) {
      if (name === "end") continue;
      const data = submissionBytes();
      data[offset] = (data[offset]! + 1) & 0xff;
      const changed = getSubmissionDecoder().decode(data) as Record<string, unknown>;
      const different = Object.keys(reference).filter(
        (key) => JSON.stringify(reference[key], bigintReplacer) !== JSON.stringify(changed[key], bigintReplacer),
      );
      expect(different, `offset ${offset} (${name})`).toHaveLength(1);
    }
  });

  test("a wrong length is refused", () => {
    expect(() => getSubmissionDecoder().decode(submissionBytes().subarray(0, 111))).toThrow();
  });

  test("fetchSubmission reads the account from the chain", async () => {
    const world = await createWorld();
    const address = b58encode(addressBytes(0x55)) as Address;
    world.svm.setAccount(encoded(address, submissionBytes()));
    const fetched = await fetchSubmission(world.client.rpc, address);
    expect(fetched.data.seq).toBe(0xcafe_f00d);
    expect(fetched.data.solver).toBe(b58encode(SUBMISSION.solver));
  });
});

describe("WinnerRecord (spec 15.10)", () => {
  const WINNER = {
    version: 0x13,
    bump: 0x24,
    bounty: addressBytes(0x31),
    solver: addressBytes(0x71),
    bountyCreatedSlot: 0x1807_f6e5_d4c3_b2a1n,
  };
  const OFFSETS = { discriminator: 0, version: 1, bump: 2, bounty: 3, solver: 35, bounty_created_slot: 67, end: 75 };

  function winnerBytes(): Uint8Array {
    const data = new Uint8Array(OFFSETS.end);
    data[OFFSETS.discriminator] = 3;
    data[OFFSETS.version] = WINNER.version;
    data[OFFSETS.bump] = WINNER.bump;
    data.set(WINNER.bounty, OFFSETS.bounty);
    data.set(WINNER.solver, OFFSETS.solver);
    data.set(u64le(WINNER.bountyCreatedSlot), OFFSETS.bounty_created_slot);
    return data;
  }

  test("the layout adds up to 75 bytes, the discriminator is 3 and the client agrees", () => {
    expect([1, 1, 1, 32, 32, 8].reduce((a, b) => a + b, 0)).toBe(75);
    expect(getWinnerRecordSize()).toBe(75);
    expect(WINNER_RECORD_DISCRIMINATOR).toBe(3);
  });

  test("every field decodes to the value placed at its offset", () => {
    const w = getWinnerRecordDecoder().decode(winnerBytes());
    expect(w.discriminator).toBe(3);
    expect(w.version).toBe(0x13);
    expect(w.bump).toBe(0x24);
    expect(w.bounty).toBe(b58encode(WINNER.bounty));
    expect(w.solver).toBe(b58encode(WINNER.solver));
    expect(w.bountyCreatedSlot).toBe(0x1807_f6e5_d4c3_b2a1n);
    expect(b58encode(WINNER.bounty)).not.toBe(b58encode(WINNER.solver));
  });

  test("encoding writes the discriminator and the same 75 bytes back", () => {
    const encoded75 = getWinnerRecordEncoder().encode({
      version: WINNER.version,
      bump: WINNER.bump,
      bounty: b58encode(WINNER.bounty) as Address,
      solver: b58encode(WINNER.solver) as Address,
      bountyCreatedSlot: WINNER.bountyCreatedSlot,
    });
    expect(Array.from(encoded75)).toEqual(Array.from(winnerBytes()));
  });

  test("a field's bytes change only that field", () => {
    const reference = getWinnerRecordDecoder().decode(winnerBytes()) as Record<string, unknown>;
    for (const [name, offset] of Object.entries(OFFSETS)) {
      if (name === "end") continue;
      const data = winnerBytes();
      data[offset] = (data[offset]! + 1) & 0xff;
      const changed = getWinnerRecordDecoder().decode(data) as Record<string, unknown>;
      const different = Object.keys(reference).filter(
        (key) => JSON.stringify(reference[key], bigintReplacer) !== JSON.stringify(changed[key], bigintReplacer),
      );
      expect(different, `offset ${offset} (${name})`).toHaveLength(1);
    }
  });

  test("one byte short is refused; the decoder does not check the discriminator", () => {
    expect(() => getWinnerRecordDecoder().decode(winnerBytes().subarray(0, 74))).toThrow();
    const wrong = winnerBytes();
    wrong[0] = 2;
    expect(getWinnerRecordDecoder().decode(wrong).discriminator).toBe(2);
  });

  test("decodeWinnerRecord keeps the address; fetchWinnerRecord reads the account from the chain", async () => {
    const address = b58encode(addressBytes(0x66)) as Address;
    expect(decodeWinnerRecord(encoded(address, winnerBytes())).address).toBe(address);
    const world = await createWorld();
    world.svm.setAccount(encoded(address, winnerBytes()));
    const fetched = await fetchWinnerRecord(world.client.rpc, address);
    expect(fetched.data.solver).toBe(b58encode(WINNER.solver));
    expect(fetched.data.bountyCreatedSlot).toBe(0x1807_f6e5_d4c3_b2a1n);
  });
});

describe("ProofUpload header (spec 15.10)", () => {
  const UPLOAD = {
    version: 0x13,
    bump: 0x24,
    bounty: addressBytes(0x31),
    solver: addressBytes(0x71),
  };
  const OFFSETS = { discriminator: 0, version: 1, bump: 2, reserved: 3, bounty: 4, solver: 36, end: 68 };

  function uploadBytes(): Uint8Array {
    const data = new Uint8Array(OFFSETS.end);
    data[OFFSETS.discriminator] = 4;
    data[OFFSETS.version] = UPLOAD.version;
    data[OFFSETS.bump] = UPLOAD.bump;
    data.set(UPLOAD.bounty, OFFSETS.bounty);
    data.set(UPLOAD.solver, OFFSETS.solver);
    return data;
  }

  test("the header adds up to 68 bytes, the discriminator is 4 and the client agrees", () => {
    expect([1, 1, 1, 1, 32, 32].reduce((a, b) => a + b, 0)).toBe(68);
    expect(getProofUploadCodec().fixedSize).toBe(68);
    expect(PROOF_UPLOAD_DISCRIMINATOR).toBe(4);
  });

  test("every field decodes to the value placed at its offset", () => {
    const u = getProofUploadDecoder().decode(uploadBytes());
    expect(u.discriminator).toBe(4);
    expect(u.version).toBe(0x13);
    expect(u.bump).toBe(0x24);
    expect(u.reserved).toBe(0);
    expect(u.bounty).toBe(b58encode(UPLOAD.bounty));
    expect(u.solver).toBe(b58encode(UPLOAD.solver));
    expect(b58encode(UPLOAD.bounty)).not.toBe(b58encode(UPLOAD.solver));
  });

  test("encoding writes the discriminator and the same 68 bytes back", () => {
    const encoded68 = getProofUploadEncoder().encode({
      version: UPLOAD.version,
      bump: UPLOAD.bump,
      reserved: 0,
      bounty: b58encode(UPLOAD.bounty) as Address,
      solver: b58encode(UPLOAD.solver) as Address,
    });
    expect(Array.from(encoded68)).toEqual(Array.from(uploadBytes()));
  });

  test("a field's bytes change only that field", () => {
    const reference = getProofUploadDecoder().decode(uploadBytes()) as Record<string, unknown>;
    for (const [name, offset] of Object.entries(OFFSETS)) {
      if (name === "end") continue;
      const data = uploadBytes();
      data[offset] = (data[offset]! + 1) & 0xff;
      const changed = getProofUploadDecoder().decode(data) as Record<string, unknown>;
      const different = Object.keys(reference).filter(
        (key) => JSON.stringify(reference[key], bigintReplacer) !== JSON.stringify(changed[key], bigintReplacer),
      );
      expect(different, `offset ${offset} (${name})`).toHaveLength(1);
    }
  });

  test("one byte short is refused; the proof after the header is not part of the decoded value", () => {
    expect(() => getProofUploadDecoder().decode(uploadBytes().subarray(0, 67))).toThrow();
    const long = new Uint8Array(68 + 4_000).fill(0xee);
    long.set(uploadBytes());
    expect(getProofUploadDecoder().decode(long)).toEqual(getProofUploadDecoder().decode(uploadBytes()));
  });

  test("decodeProofUpload keeps the address; fetchProofUpload reads an upload with a proof from the chain", async () => {
    const address = b58encode(addressBytes(0x67)) as Address;
    const withProof = new Uint8Array(68 + 260).fill(0xab);
    withProof.set(uploadBytes());
    expect(decodeProofUpload(encoded(address, withProof)).address).toBe(address);
    const world = await createWorld();
    world.svm.setAccount(encoded(address, withProof));
    const fetched = await fetchProofUpload(world.client.rpc, address);
    expect(fetched.data.solver).toBe(b58encode(UPLOAD.solver));
    expect(fetched.data.bounty).toBe(b58encode(UPLOAD.bounty));
  });
});

function bigintReplacer(_key: string, value: unknown) {
  if (typeof value === "bigint") return `${value}n`;
  if (value instanceof Uint8Array) return Array.from(value);
  return value;
}
