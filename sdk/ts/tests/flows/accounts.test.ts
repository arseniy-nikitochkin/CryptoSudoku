// Threat row 16 on the client side (lamports sent beforehand, a pre-created vault), accounts that
// are not what the program writes (owner, size, discriminator, version), and the mode byte
// (spec 5.3 "Existence", "Mode", 6 rows 14 to 16 and 27, 7.2 "Mode-aware", 9 "Mode").

import { type Address, generateKeyPairSigner } from "@solana/kit";
import { findBountyPda, findSubmissionPda } from "@sudoku-bounty/client";
import { describe, expect, it } from "vitest";
import { InvalidAccountError } from "../../src/index.ts";
import { board, solution } from "../support/svm/boards.ts";
import { rejectsWith } from "../support/svm/expect.ts";
import { addr, commitAll, create, GAP, sdk, setup } from "../support/svm/lifecycle.ts";
import {
  BOUNTY_SIZE,
  NOW,
  PROGRAM_ID,
  SPL_TOKEN,
  SUBMISSION_SIZE,
  TOKEN_2022,
  type World,
} from "../support/svm/world.ts";

const SCHEDULE = { commitFor: 600, revealFor: 7_200 };
const CD = Number(NOW) + 600;
const RD = CD + 60 + 7_200;

const bountyPda = async (creator: Address, id: bigint) => (await findBountyPda({ creator, id }))[0];
const submissionPda = async (bounty: Address, solver: Address) =>
  (await findSubmissionPda({ bounty, solver }))[0];

function mutate(
  world: World,
  address: Address,
  change: (data: Uint8Array) => Uint8Array,
  owner = PROGRAM_ID,
) {
  world.setRaw(address, owner, change(new Uint8Array(world.dataOf(address))));
}

describe("lamports sent beforehand (threat row 16)", () => {
  it("to the Bounty address of a SOL bounty: getStatus calls it absent, create works, the extra comes back at the close", async () => {
    const world = (await setup("sol", 1, 2)).world;
    const s = await setup("sol", 1, 2);
    const id = 424_242n;
    const bounty = await bountyPda(s.creator.address, id);
    const donation = 5_000_000n; // above the rent deposit
    s.world.fund(bounty, donation);
    void world;
    // Lamports do not make a Bounty: absent, with the typed error, and not in a listing.
    const absent = await rejectsWith(s.reader.sudokuBounty.getStatus(bounty), InvalidAccountError);
    expect(absent.reason).toBe("not-found");
    expect(await s.reader.sudokuBounty.listBounties()).toEqual([]);

    const created = await s.creatorClient.sudokuBounty.createBounty({
      board: s.board,
      prize: s.asset.prize(1_000_000n),
      winners: 2,
      schedule: SCHEDULE,
      id,
    });
    expect(created.bounty).toBe(bounty);
    expect(s.world.lamportsOf(bounty)).toBe(donation + 2_000_000n);
    const status = await s.creatorClient.sudokuBounty.getStatus(bounty);
    expect(status.account.id).toBe(id);

    // Commit, then nobody reveals; at the end the creator closes and gets the donation too.
    await sdk(s, 0).commit({ bounty, solution: s.solution });
    s.world.setUnix(BigInt(RD));
    const before = s.world.lamportsOf(s.creator.address);
    await s.creatorClient.sudokuBounty.closeBounty({ bounty });
    expect(s.world.exists(bounty)).toBe(false);
    expect(s.world.lamportsOf(s.creator.address)).toBe(before + donation + 2_000_000n);
  });

  for (const kind of ["spl", "t22"] as const) {
    it(`${kind}: a vault created and funded before the bounty exists is used, and what it held goes to the creator`, async () => {
      const s = await setup(kind, 1, 2);
      const { world, asset } = s;
      await asset.fund(s.creator.address, 1_000n);
      const id = 99n;
      const bounty = await bountyPda(s.creator.address, id);
      // The attacker makes the Bounty's associated token account and puts tokens in it.
      const donor = await world.actor();
      await asset.fund(donor.address, 7n);
      const vault = await world.tokenAccount(
        asset.program as Address,
        asset.mint as Address,
        bounty,
      );
      await world.transferTokens(
        asset.program as Address,
        asset.mint as Address,
        (await asset.ata(donor.address)) as Address,
        vault,
        donor,
        7n,
      );
      expect(world.tokenBalance(vault)).toBe(7n);
      const creatorBefore = await asset.balance(s.creator.address);

      const created = await s.creatorClient.sudokuBounty.createBounty({
        board: s.board,
        prize: asset.prize(100n),
        winners: 2,
        schedule: SCHEDULE,
        id,
      });
      expect(created.bounty).toBe(bounty);
      expect(world.tokenBalance(vault)).toBe(207n);
      expect(await asset.balance(s.creator.address)).toBe(creatorBefore - 200n);
      const status = await s.creatorClient.sudokuBounty.getStatus(bounty);
      expect(status.account.vault).toBe(vault);

      // No winner: the refund and the donated tokens return to the creator.
      world.setUnix(BigInt(RD));
      const done = await s.creatorClient.sudokuBounty.closeBounty({ bounty });
      expect(done).toMatchObject({ refunded: 200n, closed: true });
      expect(await asset.balance(s.creator.address)).toBe(creatorBefore + 7n);
      expect(world.exists(vault)).toBe(false);
    });
  }

  it("to a rival's Submission address: the rival's status, commit, reveal and claim are unaffected", async () => {
    const s = await setup("sol", 2, 2);
    const c = await create(s, 2);
    const rival = addr(s, 1);
    const rivalSub = await submissionPda(c.bounty, rival);
    s.world.fund(rivalSub, 9_000_000n);
    // Lamports are not a Submission.
    const before = await s.reader.sudokuBounty.getStatus(c.bounty, { solver: rival });
    expect(before.solver?.submission).toBeNull();
    expect(before.solver?.nextAction).toEqual({ kind: "commit", closesAt: c.commitDeadline });
    expect(await s.reader.sudokuBounty.listSubmissions({ bounty: c.bounty })).toEqual([]);
    // The first solver is not disturbed and the rival can still commit.
    expect((await sdk(s, 0).commit({ bounty: c.bounty, solution: s.solution })).seq).toBe(0);
    const rivalCommit = await sdk(s, 1).commit({ bounty: c.bounty, solution: s.solution });
    expect(rivalCommit.seq).toBe(1);
    expect(s.world.dataOf(rivalSub)).toHaveLength(SUBMISSION_SIZE);
    // The donation (above the rent deposit) stays in the Submission and comes back with it at the claim.
    expect(s.world.lamportsOf(rivalSub)).toBe(9_000_000n);
    s.world.setUnix(BigInt(c.commitDeadline) + GAP);
    const lamportsBefore = s.world.lamportsOf(rival);
    const r = await sdk(s, 1).reveal({ bounty: c.bounty });
    expect(r.claimed).toBe(true);
    expect(s.world.lamportsOf(rival)).toBe(lamportsBefore + 100_000_000n + 9_000_000n);
  });

  it("to the address of a closed Bounty: absent, re-creatable, and a leftover Submission's rent is recoverable", async () => {
    const s = await setup("sol", 1, 2);
    const created = await s.creatorClient.sudokuBounty.createBounty({
      board: s.board,
      prize: s.asset.prize(1_000_000n),
      winners: 1,
      schedule: SCHEDULE,
      id: 5n,
    });
    await sdk(s, 0).commit({ bounty: created.bounty, solution: s.solution });
    s.world.setUnix(BigInt(RD));
    await s.creatorClient.sudokuBounty.closeBounty({ bounty: created.bounty });
    expect(s.world.exists(created.bounty)).toBe(false);
    s.world.fund(created.bounty, 4_000_000n);
    const absent = await rejectsWith(
      s.reader.sudokuBounty.getStatus(created.bounty),
      InvalidAccountError,
    );
    expect(absent.reason).toBe("not-found");
    expect(await s.reader.sudokuBounty.listBounties()).toEqual([]);
    // The leftover Submission (the bounty no longer exists) can be closed.
    const before = s.world.lamportsOf(addr(s, 0));
    const rec = await sdk(s, 0).recoverRent({ bounty: created.bounty });
    expect(rec.rentReturned).toBe(s.world.rent(SUBMISSION_SIZE));
    expect(s.world.lamportsOf(addr(s, 0))).toBe(before + s.world.rent(SUBMISSION_SIZE));
  });
});

/** A live SOL bounty with one committed solver, and the addresses of its two accounts. */
async function live() {
  const s = await setup("sol", 2, 2);
  const c = await create(s, 2);
  await commitAll(s, c, [0]);
  const sub = await submissionPda(c.bounty, addr(s, 0));
  return { s, c, sub };
}

describe("accounts that are not what the program writes", () => {
  const variants: [
    string,
    (d: Uint8Array) => Uint8Array,
    InvalidAccountError["reason"] | null,
    number | null,
  ][] = [
    ["version 2", (d) => Uint8Array.from(d, (v, i) => (i === 1 ? 2 : v)), "unsupported-version", 2],
    ["version 0", (d) => Uint8Array.from(d, (v, i) => (i === 1 ? 0 : v)), "unsupported-version", 0],
    [
      "another discriminator",
      (d) => Uint8Array.from(d, (v, i) => (i === 0 ? 2 : v)),
      "wrong-discriminator",
      null,
    ],
    [
      "discriminator 0",
      (d) => Uint8Array.from(d, (v, i) => (i === 0 ? 0 : v)),
      "wrong-discriminator",
      null,
    ],
    ["one byte short", (d) => d.slice(0, d.length - 1), "wrong-size", null],
    ["one byte long", (d) => Uint8Array.from([...d, 0]), "wrong-size", null],
  ];
  for (const [label, change, reason, value] of variants) {
    it(`a Bounty with ${label}: a typed error from every read and action, never absent, left out of listings`, async () => {
      const { s, c } = await live();
      const bounty = c.bounty;
      mutate(s.world, bounty, change);
      const api = s.reader.sudokuBounty;
      const e = await rejectsWith(api.getStatus(bounty), InvalidAccountError);
      expect(e.reason).toBe(reason);
      expect(e.value).toBe(value);
      expect(e.address).toBe(bounty);
      await rejectsWith(api.listSubmissions({ bounty }), InvalidAccountError, "listSubmissions");
      await rejectsWith(
        sdk(s, 1).commit({ bounty, solution: s.solution }),
        InvalidAccountError,
        "commit",
      );
      s.world.setUnix(BigInt(CD) + GAP);
      await rejectsWith(sdk(s, 0).reveal({ bounty }), InvalidAccountError, "reveal");
      await rejectsWith(sdk(s, 0).claim({ bounty }), InvalidAccountError, "claim");
      await rejectsWith(
        s.creatorClient.sudokuBounty.closeBounty({ bounty }),
        InvalidAccountError,
        "close",
      );
      await rejectsWith(sdk(s, 0).recoverRent({ bounty }), InvalidAccountError, "recoverRent");
      const forms: [string, Promise<unknown>][] = [
        ["instructions.commit", sdk(s, 1).instructions.commit({ bounty, solution: s.solution })],
        ["instructions.reveal", sdk(s, 0).instructions.reveal({ bounty, solution: s.solution })],
        ["instructions.claim", sdk(s, 0).instructions.claim({ bounty })],
        [
          "instructions.closeBounty",
          s.creatorClient.sudokuBounty.instructions.closeBounty({ bounty }),
        ],
        ["instructions.recoverRent", sdk(s, 0).instructions.recoverRent({ bounty })],
      ];
      for (const [name, form] of forms) await rejectsWith(form, InvalidAccountError, name);
      expect(await api.listBounties()).toEqual([]);
      expect(await api.listBounties({ creator: s.creator.address })).toEqual([]);
      expect(await api.listBounties({ solver: addr(s, 0) })).toEqual([]);
    });
  }

  it("a Bounty owned by another program is no Bounty: a typed error, and not listed", async () => {
    const { s, c } = await live();
    mutate(s.world, c.bounty, (d) => d, SPL_TOKEN);
    const e = await rejectsWith(s.reader.sudokuBounty.getStatus(c.bounty), InvalidAccountError);
    expect(["not-found", "wrong-owner"]).toContain(e.reason);
    await rejectsWith(
      sdk(s, 1).commit({ bounty: c.bounty, solution: s.solution }),
      InvalidAccountError,
    );
    expect(await s.reader.sudokuBounty.listBounties()).toEqual([]);
  });

  it("a listing keeps the good Bounties and drops the bad ones beside them", async () => {
    const { s, c } = await live();
    const other = await generateKeyPairSigner();
    const copy = new Uint8Array(s.world.dataOf(c.bounty));
    s.world.setRaw(
      other.address,
      PROGRAM_ID,
      Uint8Array.from(copy, (v, i) => (i === 1 ? 2 : v)),
    );
    const another = await generateKeyPairSigner();
    s.world.setRaw(another.address, PROGRAM_ID, copy);
    const listed = await s.reader.sudokuBounty.listBounties();
    expect(listed.map((b) => b.bounty).sort()).toEqual([c.bounty, another.address].sort());
  });

  const submissionVariants: [
    string,
    (d: Uint8Array) => Uint8Array,
    InvalidAccountError["reason"],
  ][] = [
    ["version 2", (d) => Uint8Array.from(d, (v, i) => (i === 1 ? 2 : v)), "unsupported-version"],
    [
      "another discriminator",
      (d) => Uint8Array.from(d, (v, i) => (i === 0 ? 1 : v)),
      "wrong-discriminator",
    ],
    ["one byte short", (d) => d.slice(0, d.length - 1), "wrong-size"],
    ["one byte long", (d) => Uint8Array.from([...d, 0]), "wrong-size"],
  ];
  for (const [label, change, reason] of submissionVariants) {
    it(`a Submission with ${label}: a typed error, never read as absent, left out of listings`, async () => {
      const { s, c, sub } = await live();
      mutate(s.world, sub, change);
      const e = await rejectsWith(
        s.reader.sudokuBounty.getStatus(c.bounty, { solver: addr(s, 0) }),
        InvalidAccountError,
      );
      expect(e.reason).toBe(reason);
      s.world.setUnix(BigInt(CD) + GAP);
      await rejectsWith(sdk(s, 0).reveal({ bounty: c.bounty }), InvalidAccountError);
      // A commit would overwrite it as "absent": the SDK must not treat it so.
      await rejectsWith(sdk(s, 0).commit({ bounty: c.bounty, solution: s.solution }), Error);
      expect(await s.reader.sudokuBounty.listSubmissions({ bounty: c.bounty })).toEqual([]);
    });
  }
});

describe("mode (spec 9 'Mode')", () => {
  async function inMode(mode: number) {
    const { s, c, sub } = await live();
    s.world.setUnix(BigInt(CD) + GAP);
    mutate(s.world, c.bounty, (d) => Uint8Array.from(d, (v, i) => (i === 9 ? mode : v)));
    return { s, c, sub };
  }

  // Mode 1 is proof mode (spec 7.5): listed, readable, closable. The commit-reveal actions refuse it.
  it("a Bounty with mode 1 is listed as a proof-mode bounty by every filter that fits it", async () => {
    const { s, c } = await inMode(1);
    const api = s.reader.sudokuBounty;
    for (const filter of [
      {},
      { creator: s.creator.address },
      { asset: "SOL" as const },
      { mode: "proof" as const },
    ]) {
      const listed = await api.listBounties(filter);
      expect(
        listed.map((b) => [b.bounty, b.mode]),
        JSON.stringify(filter),
      ).toEqual([[c.bounty, "proof"]]);
    }
    expect(await api.listBounties({ mode: "commit-reveal" })).toEqual([]);
    // A proof-mode status has no reveal phase: a phase filter of commit-reveal finds nothing.
    expect(await api.listBounties({ phase: "reveal" })).toEqual([]);
  });

  it("every read and the close work on a Bounty with mode 1; the commit-reveal actions refuse it", async () => {
    const { s, c } = await inMode(1);
    const bounty = c.bounty;
    const status = await s.reader.sudokuBounty.getStatus(bounty);
    expect(status.mode).toBe("proof");
    await s.creatorClient.sudokuBounty.instructions.closeBounty({ bounty });
    const refused: [string, () => Promise<unknown>][] = [
      ["listSubmissions", () => s.reader.sudokuBounty.listSubmissions({ bounty })],
      ["commit", () => sdk(s, 1).commit({ bounty, solution: s.solution })],
      ["reveal", () => sdk(s, 0).reveal({ bounty })],
      ["claim", () => sdk(s, 0).claim({ bounty })],
      [
        "instructions.commit",
        () => sdk(s, 1).instructions.commit({ bounty, solution: s.solution }),
      ],
      [
        "instructions.reveal",
        () => sdk(s, 0).instructions.reveal({ bounty, solution: s.solution }),
      ],
      ["instructions.claim", () => sdk(s, 0).instructions.claim({ bounty })],
    ];
    s.world.sent.length = 0;
    for (const [name, call] of refused) {
      const e = await rejectsWith(call(), InvalidAccountError, name);
      expect(e.reason, name).toBe("unsupported-mode");
      expect(e.value, name).toBe(1);
    }
    expect(s.world.sent).toHaveLength(0);
  });

  // Modes above 1 are unknown to the SDK: left out of listings, refused by everything.
  for (const mode of [2, 255]) {
    it(`a Bounty with mode ${mode} is missing from every listing`, async () => {
      const { s, c } = await inMode(mode);
      const api = s.reader.sudokuBounty;
      expect(await api.listBounties()).toEqual([]);
      expect(await api.listBounties({ phase: "reveal" })).toEqual([]);
      expect(await api.listBounties({ creator: s.creator.address })).toEqual([]);
      expect(await api.listBounties({ solver: addr(s, 0) })).toEqual([]);
      expect(await api.listBounties({ asset: "SOL" })).toEqual([]);
      expect(await api.listBounties({ mode: "proof" })).toEqual([]);
      expect(await api.listBounties({ mode: "commit-reveal" })).toEqual([]);
      expect(c.bounty).toBeDefined();
    });

    it(`every action and read refuses mode ${mode} with a typed error naming the mode`, async () => {
      const { s, c } = await inMode(mode);
      const bounty = c.bounty;
      const calls: [string, () => Promise<unknown>][] = [
        ["getStatus", () => s.reader.sudokuBounty.getStatus(bounty)],
        ["listSubmissions", () => s.reader.sudokuBounty.listSubmissions({ bounty })],
        ["listWinnerRecords", () => s.reader.sudokuBounty.listWinnerRecords({ bounty })],
        ["commit", () => sdk(s, 1).commit({ bounty, solution: s.solution })],
        ["solve", () => sdk(s, 1).solve({ bounty, solution: s.solution })],
        ["reveal", () => sdk(s, 0).reveal({ bounty })],
        ["claim", () => sdk(s, 0).claim({ bounty })],
        ["closeBounty", () => s.creatorClient.sudokuBounty.closeBounty({ bounty })],
        ["recoverRent", () => sdk(s, 0).recoverRent({ bounty })],
        [
          "instructions.commit",
          () => sdk(s, 1).instructions.commit({ bounty, solution: s.solution }),
        ],
        [
          "instructions.reveal",
          () => sdk(s, 0).instructions.reveal({ bounty, solution: s.solution }),
        ],
        ["instructions.claim", () => sdk(s, 0).instructions.claim({ bounty })],
        [
          "instructions.closeBounty",
          () => s.creatorClient.sudokuBounty.instructions.closeBounty({ bounty }),
        ],
        ["instructions.recoverRent", () => sdk(s, 0).instructions.recoverRent({ bounty })],
      ];
      s.world.sent.length = 0;
      for (const [name, call] of calls) {
        const e = await rejectsWith(call(), InvalidAccountError, name);
        expect(e.reason, name).toBe("unsupported-mode");
        expect(e.value, name).toBe(mode);
      }
      expect(s.world.sent).toHaveLength(0);
    });
  }
});
void board;
void solution;
void TOKEN_2022;
void BOUNTY_SIZE;
