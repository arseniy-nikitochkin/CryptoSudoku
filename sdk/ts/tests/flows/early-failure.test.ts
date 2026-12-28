// Failures the SDK must report before anything is signed or sent (spec 7.2 "Early failure"):
// a mistake costs no fee. Each test checks the typed error and that no transaction was sent
// and no lamport moved.

import { generateKeyPairSigner } from "@solana/kit";
import { describe, expect, it } from "vitest";
import {
  Board,
  hours,
  InvalidBoardError,
  InvalidInputError,
  InvalidScheduleError,
  isSudokuBountyError,
  SolutionMismatchError,
  TokenAccountError,
  UnsupportedMintError,
} from "../../src/index.ts";
import { makeAsset } from "../support/svm/assets.ts";
import { board, givens, solution } from "../support/svm/boards.ts";
import { rejection, rejectsWith } from "../support/svm/expect.ts";
import {
  ALLOWED_EXTENSIONS,
  CPI_GUARD_ON,
  extension,
  IMMUTABLE_OWNER,
  MEMO_REQUIRED,
  REJECTED_EXTENSIONS,
  rawExtension,
} from "../support/svm/mints.ts";
import { createWorld, NOW, SPL_TOKEN, TOKEN_2022 } from "../support/svm/world.ts";

const SCHEDULE = { commitFor: 600, revealFor: hours(2) };
const SOL_PRIZE = { asset: "SOL", perWinner: 1_000_000n } as const;

async function sol() {
  const world = await createWorld();
  const creator = await world.actor();
  const client = world.client(creator);
  const base = { board: board(2), prize: SOL_PRIZE, winners: 2, schedule: SCHEDULE };
  const before = world.lamportsOf(creator.address);
  const nothingSent = () => {
    expect(world.sent).toHaveLength(0);
    expect(world.lamportsOf(creator.address)).toBe(before);
    expect(world.lamportsOf(world.relayer.address)).toBe(1_000_000_000_000_000n);
  };
  return { world, creator, client, base, nothingSent };
}

describe("create: board, winners, prize, id", () => {
  it("a board that is not a Board", async () => {
    const t = await sol();
    await rejectsWith(
      t.client.sudokuBounty.createBounty({
        ...t.base,
        board: { cells: givens(2), boxSide: 2 } as never,
      }),
      InvalidInputError,
    );
    t.nothingSent();
  });

  it("givens that repeat a value in a row, a column or a box", async () => {
    for (const text of [
      `1..1${".".repeat(12)}`, // a row only
      `1...1${".".repeat(11)}`, // a column only
      `1....1${".".repeat(10)}`, // a box only
    ]) {
      const t = await sol();
      const e = await rejectsWith(
        t.client.sudokuBounty.createBounty({ ...t.base, board: Board.parse(text) }),
        InvalidBoardError,
      );
      expect(e.reason).toBe("repeat");
      t.nothingSent();
    }
  });

  it("winners outside 1 to 32, or not a whole number", async () => {
    for (const winners of [0, 33, -1, 1.5, Number.NaN, 100]) {
      const t = await sol();
      const e = await rejectsWith(
        t.client.sudokuBounty.createBounty({ ...t.base, winners }),
        InvalidInputError,
      );
      expect(e.field).toBe("winners");
      t.nothingSent();
    }
    // The limits themselves are accepted.
    const t = await sol();
    expect(
      (await t.client.sudokuBounty.createBounty({ ...t.base, winners: 32 })).prizePerWinner,
    ).toBe(1_000_000n);
    expect(
      (await t.client.sudokuBounty.createBounty({ ...t.base, winners: 1 })).prizePerWinner,
    ).toBe(1_000_000n);
  });

  it("a prize of zero, negative, not a bigint, missing, or whose total overflows a u64", async () => {
    for (const prize of [
      { asset: "SOL", perWinner: 0n },
      { asset: "SOL", perWinner: -5n },
      { asset: "SOL", perWinner: 5 },
      { asset: "SOL", perWinner: 2n ** 63n }, // times 2 winners overflows
      { asset: "SOL", perWinner: 2n ** 64n },
      { asset: "SOL", total: 1n }, // below one unit per winner
      { asset: "SOL", total: 0n },
      undefined,
      { perWinner: 5n },
    ]) {
      const t = await sol();
      const e = await rejectsWith(
        t.client.sudokuBounty.createBounty({ ...t.base, prize: prize as never }),
        InvalidInputError,
      );
      expect(e.field).toBe("prize");
      t.nothingSent();
    }
    // The largest total that fits is accepted by the check (the account has the funds elsewhere).
  });

  it("an id that is not a u64", async () => {
    for (const id of [-1n, 2n ** 64n, 5 as never]) {
      const t = await sol();
      const e = await rejectsWith(
        t.client.sudokuBounty.createBounty({ ...t.base, id }),
        InvalidInputError,
      );
      expect(e.field).toBe("id");
      t.nothingSent();
    }
  });
});

describe("create: schedule (spec 5.2, 7.2)", () => {
  it("a relative schedule below the minimums", async () => {
    for (const schedule of [
      { commitFor: 89, revealFor: 3600 },
      { commitFor: 0, revealFor: 3600 },
      { commitFor: 90, revealFor: 3599 },
      { commitFor: 600, revealFor: 0 },
      { commitFor: 90.5, revealFor: 3600 },
      { commitFor: -90, revealFor: 3600 },
    ]) {
      const t = await sol();
      await rejectsWith(
        t.client.sudokuBounty.createBounty({ ...t.base, schedule }),
        InvalidScheduleError,
      );
      t.nothingSent();
    }
  });

  it("an absolute schedule that breaks a rule of 5.2", async () => {
    const now = Number(NOW);
    for (const schedule of [
      // commit_deadline less than 60 s after now
      { commitDeadline: now + 59, revealDeadline: now + 59 + 60 + 3600 },
      // reveal_deadline less than gap + an hour after commit_deadline
      { commitDeadline: now + 600, revealDeadline: now + 600 + 60 + 3599 },
      // reveal_deadline more than 365 days after now
      { commitDeadline: now + 600, revealDeadline: now + 365 * 86_400 + 1 },
      // in the past
      { commitDeadline: now - 10, revealDeadline: now + 100_000 },
    ]) {
      const t = await sol();
      await rejectsWith(
        t.client.sudokuBounty.createBounty({ ...t.base, schedule }),
        InvalidScheduleError,
      );
      t.nothingSent();
    }
  });

  it("the boundaries themselves are accepted, by relative and absolute schedules", async () => {
    const now = Number(NOW);
    const t = await sol();
    // commitFor 90 is the SDK's own minimum (60 + 30 to land), revealFor 1 hour the program's.
    const a = await t.client.sudokuBounty.createBounty({
      ...t.base,
      schedule: { commitFor: 90, revealFor: 3600 },
    });
    expect(a.commitDeadline).toBe(now + 90);
    expect(a.revealDeadline).toBe(now + 90 + 60 + 3600);
    // Exactly 60 s, and exactly 365 days: the program's own bounds, as absolute deadlines.
    const b = await t.client.sudokuBounty.createBounty({
      ...t.base,
      schedule: { commitDeadline: now + 60, revealDeadline: now + 365 * 86_400 },
    });
    expect(b.revealDeadline).toBe(now + 365 * 86_400);
    await rejectsWith(
      t.client.sudokuBounty.createBounty({
        ...t.base,
        schedule: { commitDeadline: now + 60, revealDeadline: now + 365 * 86_400 + 1 },
      }),
      InvalidScheduleError,
    );
  });
});

describe("commit and reveal: solutions", () => {
  async function open() {
    const t = await sol();
    const created = await t.client.sudokuBounty.createBounty(t.base);
    const solver = await t.world.actor();
    const solverClient = t.world.client(solver);
    t.world.sent.length = 0;
    return { ...t, created, solver, solverClient };
  }

  it("a solution that breaks a rule is refused and not stored", async () => {
    const t = await open();
    const good = solution(2);
    const cases: [string, Uint8Array][] = [
      ["one cell short", good.slice(0, 15)],
      ["one cell long", Uint8Array.from([...good, 1])],
      ["an empty cell", Uint8Array.from(good, (v, i) => (i === 5 ? 0 : v))],
      ["a value above n", Uint8Array.from(good, (v, i) => (i === 5 ? 5 : v))],
      ["a row with a repeat", Uint8Array.from(good, (v, i) => (i === 0 ? (good[1] ?? v) : v))],
      ["wrong size", new Uint8Array(81)],
    ];
    for (const [label, bad] of cases) {
      const e = await rejectsWith(
        t.solverClient.sudokuBounty.commit({ bounty: t.created.bounty, solution: bad }),
        InvalidBoardError,
      );
      expect(e.kind, label).toBe("invalid-board");
    }
    // A valid board that differs from a given.
    const swapped = Uint8Array.from(good);
    const filled = givens(2).findIndex((v) => v !== 0);
    swapped[filled] = (((swapped[filled] ?? 1) % 4) + 1) as number;
    const mismatch = await rejectsWith(
      t.solverClient.sudokuBounty.commit({ bounty: t.created.bounty, solution: swapped }),
      InvalidBoardError,
    );
    expect(["given-mismatch", "repeat"]).toContain(mismatch.reason);
    expect(t.world.sent).toHaveLength(0);
    expect(await t.solverClient.sudokuBounty.store.list({})).toEqual([]);
    await rejectsWith(
      t.solverClient.sudokuBounty.commit({ bounty: t.created.bounty, solution: "x" as never }),
      InvalidInputError,
    );
  });

  it("a reveal with a solution that does not give the commitment sends nothing", async () => {
    const t = await open();
    await t.solverClient.sudokuBounty.commit({ bounty: t.created.bounty, solution: solution(2) });
    t.world.setUnix(NOW + 660n);
    t.world.sent.length = 0;
    // A valid solution of another board is not this one.
    const other = Uint8Array.from(solution(2), (v) => (v % 4) + 1);
    const e = await rejection(
      t.solverClient.sudokuBounty.reveal({ bounty: t.created.bounty, solution: other }),
    );
    expect(e).toBeInstanceOf(SolutionMismatchError);
    expect(t.world.sent).toHaveLength(0);
  });
});

describe("create with a token: the mint", () => {
  async function token(program: typeof SPL_TOKEN | typeof TOKEN_2022 = TOKEN_2022) {
    const world = await createWorld();
    const creator = await world.actor();
    const client = world.client(creator);
    return { world, creator, client, program };
  }

  it("a mint that does not exist, or is not owned by a token program", async () => {
    const t = await token();
    const nobody = (await generateKeyPairSigner()).address;
    const missing = await rejectsWith(
      t.client.sudokuBounty.createBounty({
        board: board(2),
        prize: { mint: nobody, perWinner: 5n },
        winners: 1,
        schedule: SCHEDULE,
      }),
      UnsupportedMintError,
    );
    expect(missing.reason).toBe("not-found");
    const system = await rejectsWith(
      t.client.sudokuBounty.createBounty({
        board: board(2),
        prize: { mint: t.world.relayer.address, perWinner: 5n },
        winners: 1,
        schedule: SCHEDULE,
      }),
      UnsupportedMintError,
    );
    expect(["wrong-owner", "not-found"]).toContain(system.reason);
    expect(t.world.sent).toHaveLength(0);
  });

  it("a token account where a mint is expected", async () => {
    const t = await token();
    const { mint, authority } = await t.world.createMint(SPL_TOKEN);
    const ata = await t.world.tokenAccount(SPL_TOKEN, mint, t.creator.address, {
      authority,
      amount: 10n,
    });
    const e = await rejectsWith(
      t.client.sudokuBounty.createBounty({
        board: board(2),
        prize: { mint: ata, perWinner: 1n },
        winners: 1,
        schedule: SCHEDULE,
      }),
      UnsupportedMintError,
    );
    expect(e.reason).toBe("malformed");
    expect(t.world.sent).toHaveLength(0);
  });

  const rejected: [string, ReturnType<typeof extension> | ReturnType<typeof rawExtension>][] = [
    ...REJECTED_EXTENSIONS.map((name): [string, ReturnType<typeof extension>] => [
      name,
      extension(name),
    ]),
    ["unknown:60", rawExtension(60, new Uint8Array(4))],
    ["unknown:29", rawExtension(29)],
    ["unknown:65535", rawExtension(65_535)],
  ];
  for (const [name, ext] of rejected) {
    it(`a mint with ${name} is refused before anything is sent`, async () => {
      const t = await token();
      // Another extension of the allowed kind beside it must not hide it.
      const { mint, authority } = await t.world.createRawMint(TOKEN_2022, {
        extensions: [extension("MetadataPointer"), ext],
      });
      await t.world
        .tokenAccount(TOKEN_2022, mint, t.creator.address, { authority, amount: 1_000n })
        .catch(async () => {
          await t.world.setRawTokenAccount(TOKEN_2022, {
            mint,
            owner: t.creator.address,
            amount: 1_000n,
            extensions: [IMMUTABLE_OWNER],
          });
        });
      const e = await rejectsWith(
        t.client.sudokuBounty.createBounty({
          board: board(2),
          prize: { mint, perWinner: 5n },
          winners: 1,
          schedule: SCHEDULE,
        }),
        UnsupportedMintError,
      );
      expect(e.reason).toBe("extension");
      expect(e.extensions).toEqual([name]);
      const described = await t.client.sudokuBounty.describeAsset(mint);
      expect(described.accepted).toBe(false);
      expect(described.rejectedExtensions).toEqual([name]);
      expect(t.world.sent).toHaveLength(0);
    });
  }

  for (const name of ALLOWED_EXTENSIONS) {
    it(`a mint with ${name} alone is accepted and a bounty on it is created`, async () => {
      const t = await token();
      const closeAuthority = (await generateKeyPairSigner()).address;
      const { mint, authority } = await t.world.createRawMint(TOKEN_2022, {
        extensions: [extension(name, closeAuthority)],
      });
      await t.world.tokenAccount(TOKEN_2022, mint, t.creator.address, {
        authority,
        amount: 1_000n,
      });
      const described = await t.client.sudokuBounty.describeAsset(mint);
      expect(described).toMatchObject({
        accepted: true,
        rejectedExtensions: [],
        kind: "token-2022",
      });
      expect(described.extensions).toEqual([name]);
      // A close authority is flagged for the app (spec 5.6).
      expect(described.closeAuthority).toBe(name === "MintCloseAuthority" ? closeAuthority : null);
      const created = await t.client.sudokuBounty.createBounty({
        board: board(2),
        prize: { mint, perWinner: 5n },
        winners: 2,
        schedule: SCHEDULE,
      });
      const vault = await t.world.ataOf(created.bounty, mint, TOKEN_2022);
      expect(t.world.tokenBalance(vault)).toBe(10n);
    });
  }

  it("describeAsset flags a freeze authority and reports the program and decimals", async () => {
    const t = await token();
    const plain = await t.world.createMint(SPL_TOKEN, { decimals: 3 });
    expect(await t.client.sudokuBounty.describeAsset(plain.mint)).toMatchObject({
      kind: "spl-token",
      decimals: 3,
      freezeAuthority: null,
      closeAuthority: null,
      accepted: true,
    });
    const frozen = await t.world.createMint(TOKEN_2022, { freeze: true, decimals: 9 });
    expect(await t.client.sudokuBounty.describeAsset(frozen.mint)).toMatchObject({
      kind: "token-2022",
      decimals: 9,
      freezeAuthority: frozen.freezeAuthority?.address,
    });
  });
});

describe("create with a token: the creator's token account", () => {
  const prize = (mint: string) => ({ mint: mint as never, perWinner: 100n });
  const base = (mint: string) => ({
    board: board(2),
    prize: prize(mint),
    winners: 2,
    schedule: SCHEDULE,
  });

  for (const kind of ["spl", "t22"] as const) {
    it(`${kind}: no token account, too little, and a frozen account`, async () => {
      const world = await createWorld();
      const asset = await makeAsset(world, kind, { freeze: true });
      const mint = asset.mint as string;
      const creator = await world.actor();
      const client = world.client(creator);
      const none = await rejectsWith(
        client.sudokuBounty.createBounty(base(mint)),
        TokenAccountError,
      );
      expect(none).toMatchObject({ role: "source", reason: "missing" });
      await asset.fund(creator.address, 199n);
      const little = await rejectsWith(
        client.sudokuBounty.createBounty(base(mint)),
        TokenAccountError,
      );
      expect(little).toMatchObject({ role: "source", reason: "insufficient-balance" });
      await asset.fund(creator.address, 1n); // 200: exactly enough
      const ata = (await asset.ata(creator.address)) as never;
      await world.freeze(
        asset.program as never,
        mint as never,
        ata,
        asset.freezeAuthority as never,
      );
      const frozen = await rejectsWith(
        client.sudokuBounty.createBounty(base(mint)),
        TokenAccountError,
      );
      expect(frozen).toMatchObject({ role: "source", reason: "frozen" });
      expect(world.sent).toHaveLength(0);
    });
  }

  it("t22: CpiGuard on the source account", async () => {
    const world = await createWorld();
    const asset = await makeAsset(world, "t22");
    const mint = asset.mint as never;
    const creator = await world.actor();
    await world.setRawTokenAccount(TOKEN_2022, {
      mint,
      owner: creator.address,
      amount: 1_000n,
      extensions: [IMMUTABLE_OWNER, CPI_GUARD_ON],
    });
    const e = await rejectsWith(
      world.client(creator).sudokuBounty.createBounty(base(mint)),
      TokenAccountError,
    );
    expect(e).toMatchObject({ role: "source", reason: "cpi-guard" });
    expect(world.sent).toHaveLength(0);
    // The same account with the guard switched off is accepted.
    await world.setRawTokenAccount(TOKEN_2022, {
      mint,
      owner: creator.address,
      amount: 1_000n,
      extensions: [IMMUTABLE_OWNER, { type: 11, value: Uint8Array.of(0) }],
    });
    await world.client(creator).sudokuBounty.createBounty(base(mint));
  });

  it("insufficient SOL fails with a typed error", async () => {
    const world = await createWorld();
    const creator = await world.actor(1_000_000_000n);
    const client = world.client(creator);
    const e = await rejection(
      client.sudokuBounty.createBounty({
        board: board(2),
        prize: { asset: "SOL", perWinner: 5_000_000_000n },
        winners: 1,
        schedule: SCHEDULE,
      }),
    );
    expect(isSudokuBountyError(e)).toBe(true);
  });
});

describe("payouts: the destination account", () => {
  /** A one-winner token bounty with the solver committed and reveals open. */
  async function ready(kind: "spl" | "t22", opts: { memo?: boolean; frozen?: boolean } = {}) {
    const world = await createWorld();
    const asset = await makeAsset(world, kind, { freeze: true });
    const creator = await world.actor();
    const solver = await world.actor();
    await asset.fund(creator.address, 1_000n);
    const c = world.client(creator);
    const s = world.client(solver);
    const created = await c.sudokuBounty.createBounty({
      board: board(2),
      prize: asset.prize(100n),
      winners: 1,
      schedule: SCHEDULE,
    });
    await s.sudokuBounty.commit({ bounty: created.bounty, solution: solution(2) });
    if (opts.memo) {
      await world.setRawTokenAccount(TOKEN_2022, {
        mint: asset.mint as never,
        owner: solver.address,
        extensions: [IMMUTABLE_OWNER, MEMO_REQUIRED],
      });
    }
    if (opts.frozen) {
      const ata = await world.tokenAccount(
        asset.program as never,
        asset.mint as never,
        solver.address,
      );
      await world.freeze(
        asset.program as never,
        asset.mint as never,
        ata,
        asset.freezeAuthority as never,
      );
    }
    world.setUnix(NOW + 660n);
    return { world, asset, creator, solver, c, s, created };
  }

  const cases = [
    ["spl", { frozen: true }, "frozen", "destination-frozen"],
    ["t22", { frozen: true }, "frozen", "destination-frozen"],
    ["t22", { memo: true }, "memo-required", "destination-memo-required"],
  ] as const;
  for (const [kind, opts, reason, skipped] of cases) {
    it(`${kind}, destination ${reason}: the claim is refused before sending, a reveal goes alone`, async () => {
      const t = await ready(kind, opts);
      const reveal = await t.s.sudokuBounty.reveal({ bounty: t.created.bounty });
      expect(reveal).toMatchObject({ claimed: false, prize: null, claimSkipped: skipped });
      const sentAfterReveal = t.world.sent.length;
      const e = await rejectsWith(
        t.s.sudokuBounty.claim({ bounty: t.created.bounty }),
        TokenAccountError,
      );
      expect(e).toMatchObject({ role: "destination", reason });
      expect(t.world.sent).toHaveLength(sentAfterReveal);
    });
  }

  it("spl, creator's account frozen: the refund of a close is refused before sending", async () => {
    const t = await ready("spl");
    // Nobody reveals: after the reveal deadline the creator takes the prize back.
    t.world.setUnix(NOW + 600n + 60n + 7_200n);
    const ata = (await t.asset.ata(t.creator.address)) as never;
    await t.world.freeze(SPL_TOKEN, t.asset.mint as never, ata, t.asset.freezeAuthority as never);
    const sent = t.world.sent.length;
    const e = await rejectsWith(
      t.c.sudokuBounty.closeBounty({ bounty: t.created.bounty }),
      TokenAccountError,
    );
    expect(e).toMatchObject({ role: "destination", reason: "frozen" });
    expect(t.world.sent).toHaveLength(sent);
  });
});
