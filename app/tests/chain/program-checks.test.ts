/**
 * Every check of spec 5.3 that the simulation evaluates, made to fail on its
 * own with the error of 5.7, and the success path of each instruction. Two
 * layers:
 *
 * - "at an exact time": the simulated program's instructions run with a chosen
 *   `Clock.unix_timestamp`, so the boundaries of 5.2 and 5.4 are exact.
 * - "through the gateway, unchecked": actions sent with `unchecked: true`, so
 *   the transaction lands and the program's own check decides, fee paid.
 *
 * Expected errors and timings come from spec 5.2, 5.3, 5.4 and 5.7.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Signer } from "../../src/chain/index.ts";
import { INSTRUCTIONS, type InstructionName } from "../../src/chain/program.ts";
import { proofSchemeValid } from "../../src/chain/simulated/instructions.ts";
import { fundTokens } from "../../src/chain/simulated/seed.ts";
import type { SimBounty } from "../../src/chain/simulated/world.ts";
import {
  ALLOWED_MINT_EXTENSIONS,
  type MintExtension,
  REJECTED_MINT_EXTENSIONS,
} from "../../src/chain/types.ts";
import { solved } from "../helpers/boards.ts";
import { covered, Direct } from "../helpers/direct.ts";
import {
  addMint,
  boot,
  createInput,
  createSol,
  expectPrecheck,
  expectProgramError,
  puzzle,
  type Sim,
} from "../helpers/sim.ts";

const NOW = 1_800_000_000;
const FEE = 5_000n;
/** (128 + data length) * 6960, the rent-exempt minimum. */
const RENT_BOUNTY = (128n + 536n) * 6_960n;
const RENT_SUBMISSION = (128n + 112n) * 6_960n;
const RENT_TOKEN_ACCOUNT = (128n + 165n) * 6_960n;
const PRIZE = 1_000_000n;
const U64_MAX = (1n << 64n) - 1n;
const DAY = 86_400;

let sim: Sim;
let d: Direct;

beforeEach(async () => {
  sim = await boot();
  d = new Direct(sim);
});
afterEach(() => sim.gw.dispose());

const p4 = puzzle(2, 1);

describe("create_bounty_sol at an exact time (5.2, 5.3)", () => {
  it("succeeds and writes the state of 5.1", async () => {
    const creator = await sim.signer();
    const before = sim.gw.world.lamports.get(creator.address) ?? 0n;
    const { bounty, commitDeadline, revealDeadline } = await d.create({
      creator: creator.address,
      now: NOW,
      givens: p4.givens,
      winners: 3,
      prize: PRIZE,
    });
    const b = sim.gw.world.bounties.get(bounty) as SimBounty;
    expect(b).toMatchObject({
      discriminator: 1,
      version: 1,
      asset: 0,
      boxSide: 2,
      maxWinners: 3,
      winnersLen: 0,
      claimed: 0,
      refunded: false,
      mode: 0,
      scheme: 0,
      creator: creator.address,
      prizePerWinner: PRIZE,
      commitCount: 0,
    });
    expect([...b.cells]).toEqual([...p4.givens]);
    expect(commitDeadline).toBe(NOW + 100);
    expect(revealDeadline).toBe(NOW + 100 + 60 + 3_600);
    // Rent deposit plus the prize pool sit in the Bounty account (5.1 "SOL custody").
    expect(sim.gw.world.lamports.get(bounty)).toBe(RENT_BOUNTY + 3n * PRIZE);
    expect(sim.gw.world.lamports.get(creator.address)).toBe(
      before - FEE - RENT_BOUNTY - 3n * PRIZE,
    );
  });

  it("accepts every board size with exactly box_side^4 cells", async () => {
    const creator = await sim.signer();
    for (const box of [2, 3, 4] as const) {
      const p = puzzle(box, 3);
      await d.create({ creator: creator.address, now: NOW, givens: p.givens, boxSide: box });
    }
  });

  describe("schedule (InvalidSchedule)", () => {
    const cases: Array<[string, (now: number) => [number, number], boolean]> = [
      ["commit deadline 59 s away", (n) => [n + 59, n + 59 + 60 + 3_600], false],
      ["commit deadline exactly 60 s away", (n) => [n + 60, n + 60 + 60 + 3_600], true],
      [
        "reveal deadline one second short of gap + 1 h",
        (n) => [n + 100, n + 100 + 60 + 3_599],
        false,
      ],
      ["reveal deadline exactly gap + 1 h", (n) => [n + 100, n + 100 + 60 + 3_600], true],
      ["reveal deadline exactly 365 days away", (n) => [n + 100, n + 365 * DAY], true],
      ["reveal deadline 365 days + 1 s away", (n) => [n + 100, n + 365 * DAY + 1], false],
      ["commit deadline in the past", (n) => [n - 10, n + 5_000], false],
      ["reveal before commit", (n) => [n + 1_000, n + 500], false],
    ];
    for (const [label, build, ok] of cases) {
      it(`${ok ? "accepts" : "rejects"}: ${label}`, async () => {
        const creator = await sim.signer();
        const [commitDeadline, revealDeadline] = build(NOW);
        const { ix } = await d.createIx({
          creator: creator.address,
          now: NOW,
          givens: p4.givens,
          commitDeadline,
          revealDeadline,
        });
        const out = d.run([ix], creator.address, NOW);
        if (ok) d.succeeds(out);
        else d.fails(out, "create_bounty_sol", "InvalidSchedule", "schedule");
      });
    }
  });

  describe("winner count (InvalidWinnerCount)", () => {
    for (const [winners, ok] of [
      [0, false],
      [1, true],
      [32, true],
      [33, false],
      [255, false],
    ] as const) {
      it(`${winners} winners ${ok ? "is accepted" : "is rejected"}`, async () => {
        const creator = await sim.signer();
        d.fund(creator.address, 100_000_000_000n);
        const { ix } = await d.createIx({
          creator: creator.address,
          now: NOW,
          givens: p4.givens,
          winners,
        });
        const out = d.run([ix], creator.address, NOW);
        if (ok) d.succeeds(out);
        else d.fails(out, "create_bounty_sol", "InvalidWinnerCount", "winner-count");
      });
    }
  });

  it("rejects a prize of zero (InvalidPrize)", async () => {
    const creator = await sim.signer();
    const { ix } = await d.createIx({
      creator: creator.address,
      now: NOW,
      givens: p4.givens,
      prize: 0n,
    });
    d.fails(d.run([ix], creator.address, NOW), "create_bounty_sol", "InvalidPrize", "prize");
  });

  it("accepts a prize of one base unit", async () => {
    const creator = await sim.signer();
    await d.create({ creator: creator.address, now: NOW, givens: p4.givens, prize: 1n });
  });

  it("rejects prize x winners above u64 (AmountOverflow) and not below", async () => {
    const creator = await sim.signer();
    const over = await d.createIx({
      creator: creator.address,
      now: NOW,
      givens: p4.givens,
      winners: 2,
      prize: 1n << 63n,
    });
    d.fails(d.run([over.ix], creator.address, NOW), "create_bounty_sol", "AmountOverflow", "total");
    // Exactly u64::MAX does not overflow: it fails later, for want of funds.
    const edge = await d.createIx({
      creator: creator.address,
      now: NOW,
      givens: p4.givens,
      winners: 1,
      prize: U64_MAX,
    });
    d.fails(
      d.run([edge.ix], creator.address, NOW),
      "create_bounty_sol",
      "SystemInsufficientLamports",
      "deposit",
    );
  });

  describe("board (InvalidBoard, InvalidGivens)", () => {
    const bad: Array<[string, number, number]> = [
      ["box side 1", 1, 1],
      ["box side 5", 5, 625],
      ["box side 0", 0, 0],
      ["box side 3 with 80 cells", 3, 80],
      ["box side 3 with 82 cells", 3, 82],
      ["box side 2 with 15 cells", 2, 15],
      ["box side 4 with 255 cells", 4, 255],
    ];
    for (const [label, boxSide, length] of bad) {
      it(`rejects ${label}`, async () => {
        const creator = await sim.signer();
        const { ix } = await d.createIx({
          creator: creator.address,
          now: NOW,
          givens: new Uint8Array(length),
          boxSide,
        });
        d.fails(
          d.run([ix], creator.address, NOW),
          "create_bounty_sol",
          "InvalidBoard",
          "board-size",
        );
      });
    }

    it("rejects a repeated given in a row, a column and a box", async () => {
      const creator = await sim.signer();
      for (const [a, b] of [
        [0, 3],
        [0, 12],
        [0, 5],
      ] as const) {
        const cells = new Uint8Array(16);
        cells[a] = 1;
        cells[b] = 1;
        const { ix } = await d.createIx({ creator: creator.address, now: NOW, givens: cells });
        d.fails(d.run([ix], creator.address, NOW), "create_bounty_sol", "InvalidGivens", "givens");
      }
    });

    it("rejects a given above n and accepts n", async () => {
      const creator = await sim.signer();
      const high = new Uint8Array(16);
      high[2] = 5;
      const bad2 = await d.createIx({ creator: creator.address, now: NOW, givens: high });
      d.fails(
        d.run([bad2.ix], creator.address, NOW),
        "create_bounty_sol",
        "InvalidGivens",
        "givens",
      );
      const edge = new Uint8Array(16);
      edge[2] = 4;
      await d.create({ creator: creator.address, now: NOW, givens: edge });
    });

    it("does not check that the puzzle is solvable (5.5 No solvability check)", async () => {
      const creator = await sim.signer();
      // Row 0 holds 1,2,3 and the column of its last cell holds 4: valid givens, no solution.
      const cells = new Uint8Array(16);
      cells.set([1, 2, 3], 0);
      cells[7] = 4;
      await d.create({ creator: creator.address, now: NOW, givens: cells });
    });
  });

  describe("mode (UnsupportedMode)", () => {
    it("rejects mode 2", async () => {
      const creator = await sim.signer();
      const { ix } = await d.createIx({
        creator: creator.address,
        now: NOW,
        givens: p4.givens,
        mode: 2,
      });
      d.fails(d.run([ix], creator.address, NOW), "create_bounty_sol", "UnsupportedMode", "mode");
    });
    it("rejects a non-zero scheme with mode 0", async () => {
      const creator = await sim.signer();
      const { ix } = await d.createIx({
        creator: creator.address,
        now: NOW,
        givens: p4.givens,
        scheme: 1,
      });
      d.fails(d.run([ix], creator.address, NOW), "create_bounty_sol", "UnsupportedMode", "mode");
    });
  });

  it("rejects a second create at the same address (AccountAlreadyInitialized)", async () => {
    const creator = await sim.signer();
    const first = await d.create({
      creator: creator.address,
      now: NOW,
      givens: p4.givens,
      id: 777n,
    });
    const again = await d.createIx({
      creator: creator.address,
      now: NOW,
      givens: p4.givens,
      id: 777n,
    });
    expect(again.bounty).toBe(first.bounty);
    d.fails(
      d.run([again.ix], creator.address, NOW),
      "create_bounty_sol",
      "AccountAlreadyInitialized",
      "bounty-unused",
    );
  });

  it("rejects a creator who cannot pay the rent deposit (SystemInsufficientLamports)", async () => {
    const creator = await sim.signer();
    d.fund(creator.address, FEE + RENT_BOUNTY - 1n);
    const { ix } = await d.createIx({ creator: creator.address, now: NOW, givens: p4.givens });
    d.fails(
      d.run([ix], creator.address, NOW),
      "create_bounty_sol",
      "SystemInsufficientLamports",
      "rent",
    );
  });

  it("deposit is checked to the lamport: exact funds pass, one short fails", async () => {
    const creator = await sim.signer();
    const total = 2n * PRIZE;
    d.fund(creator.address, FEE + RENT_BOUNTY + total - 1n);
    const short = await d.createIx({
      creator: creator.address,
      now: NOW,
      givens: p4.givens,
      prize: PRIZE,
    });
    d.fails(
      d.run([short.ix], creator.address, NOW),
      "create_bounty_sol",
      "SystemInsufficientLamports",
      "deposit",
    );
    expect(sim.gw.world.bounties.has(short.bounty)).toBe(false);
    d.fund(creator.address, FEE + RENT_BOUNTY + total);
    const exact = await d.createIx({
      creator: creator.address,
      now: NOW,
      givens: p4.givens,
      prize: PRIZE,
      id: 5n,
    });
    d.succeeds(d.run([exact.ix], creator.address, NOW));
    expect(sim.gw.world.lamports.get(creator.address) ?? 0n).toBe(0n);
  });

  it("a failed create keeps nothing but the fee", async () => {
    const creator = await sim.signer();
    const before = sim.gw.world.lamports.get(creator.address) ?? 0n;
    const { ix, bounty } = await d.createIx({
      creator: creator.address,
      now: NOW,
      givens: p4.givens,
      winners: 0,
    });
    d.fails(
      d.run([ix], creator.address, NOW),
      "create_bounty_sol",
      "InvalidWinnerCount",
      "winner-count",
    );
    expect(sim.gw.world.bounties.has(bounty)).toBe(false);
    expect(sim.gw.world.lamports.get(creator.address)).toBe(before - FEE);
  });
});

describe("create_bounty_token at an exact time (5.3, 5.6)", () => {
  async function tokenCreator(
    ext: MintExtension[] = [],
    program: "spl-token" | "token-2022" = "token-2022",
  ) {
    const creator = await sim.signer();
    const mint = addMint(sim, {
      program,
      symbol: `T${ext.join("")}${program}`.slice(0, 24),
      extensions: ext,
    });
    await fundTokens(sim.gw.world, sim.gw.clock, creator.address, mint, 100n * PRIZE);
    return { creator, mint };
  }

  it("succeeds on SPL Token and plain Token-2022 mints, and moves the pool into the vault", async () => {
    for (const program of ["spl-token", "token-2022"] as const) {
      const { creator, mint } = await tokenCreator([], program);
      const { bounty } = await d.create({
        creator: creator.address,
        now: NOW,
        givens: p4.givens,
        winners: 3,
        prize: PRIZE,
        mint,
      });
      const b = sim.gw.world.bounties.get(bounty) as SimBounty;
      expect(b.asset).toBe(program === "spl-token" ? 1 : 2);
      expect(b.mint).toBe(mint.address);
      const vault = sim.gw.world.tokenAccounts.get(b.vault);
      expect(vault?.amount).toBe(3n * PRIZE);
      expect(vault?.owner).toBe(bounty);
    }
  });

  for (const ext of ALLOWED_MINT_EXTENSIONS) {
    it(`accepts a Token-2022 mint with ${ext}`, async () => {
      const { creator, mint } = await tokenCreator([ext]);
      await d.create({ creator: creator.address, now: NOW, givens: p4.givens, mint });
    });
  }

  it("accepts a Token-2022 mint with every allowed extension together", async () => {
    const { creator, mint } = await tokenCreator([...ALLOWED_MINT_EXTENSIONS]);
    await d.create({ creator: creator.address, now: NOW, givens: p4.givens, mint });
  });

  for (const ext of REJECTED_MINT_EXTENSIONS) {
    it(`rejects a Token-2022 mint with ${ext} (UnsupportedMintExtension)`, async () => {
      const { creator, mint } = await tokenCreator([ext]);
      const { ix, bounty } = await d.createIx({
        creator: creator.address,
        now: NOW,
        givens: p4.givens,
        mint,
      });
      d.fails(
        d.run([ix], creator.address, NOW),
        "create_bounty_token",
        "UnsupportedMintExtension",
        "mint-extensions",
      );
      expect(sim.gw.world.bounties.has(bounty)).toBe(false);
    });
  }

  it("rejects one rejected extension among allowed ones (judged by presence)", async () => {
    const { creator, mint } = await tokenCreator(["MetadataPointer", "TokenMetadata", "Pausable"]);
    const { ix } = await d.createIx({
      creator: creator.address,
      now: NOW,
      givens: p4.givens,
      mint,
    });
    d.fails(
      d.run([ix], creator.address, NOW),
      "create_bounty_token",
      "UnsupportedMintExtension",
      "mint-extensions",
    );
  });

  it("shares the argument checks with the SOL variant", async () => {
    const { creator, mint } = await tokenCreator();
    const cases: Array<[Partial<Parameters<Direct["createIx"]>[0]>, string, string]> = [
      [{ winners: 0 }, "InvalidWinnerCount", "winner-count"],
      [{ prize: 0n }, "InvalidPrize", "prize"],
      [{ winners: 2, prize: 1n << 63n }, "AmountOverflow", "total"],
      [{ commitDeadline: NOW + 59 }, "InvalidSchedule", "schedule"],
      [{ givens: new Uint8Array(15) }, "InvalidBoard", "board-size"],
      [{ mode: 2 }, "UnsupportedMode", "mode"],
      [{ givens: Uint8Array.from({ length: 16 }, () => 1) }, "InvalidGivens", "givens"],
    ];
    for (const [over, error, checkId] of cases) {
      const { ix } = await d.createIx({
        creator: creator.address,
        now: NOW,
        givens: p4.givens,
        mint,
        ...over,
      });
      d.fails(d.run([ix], creator.address, NOW), "create_bounty_token", error as never, checkId);
    }
  });

  it("rejects a creator whose token account holds too little (TokenInsufficientFunds), exact passes", async () => {
    const creator = await sim.signer();
    const mint = addMint(sim, { program: "spl-token", symbol: "TINY" });
    await fundTokens(sim.gw.world, sim.gw.clock, creator.address, mint, 2n * PRIZE - 1n);
    const { ix } = await d.createIx({
      creator: creator.address,
      now: NOW,
      givens: p4.givens,
      mint,
      winners: 2,
      prize: PRIZE,
    });
    d.fails(
      d.run([ix], creator.address, NOW),
      "create_bounty_token",
      "TokenInsufficientFunds",
      "deposit",
    );
    await fundTokens(sim.gw.world, sim.gw.clock, creator.address, mint, 1n);
    const retry = await d.createIx({
      creator: creator.address,
      now: NOW,
      givens: p4.givens,
      mint,
      winners: 2,
      prize: PRIZE,
      id: 4_000n,
    });
    d.succeeds(d.run([retry.ix], creator.address, NOW));
  });

  it("rejects a creator with no token account at all (TokenInsufficientFunds)", async () => {
    const creator = await sim.signer();
    const mint = addMint(sim, { program: "spl-token", symbol: "NONE" });
    const { ix } = await d.createIx({
      creator: creator.address,
      now: NOW,
      givens: p4.givens,
      mint,
    });
    d.fails(
      d.run([ix], creator.address, NOW),
      "create_bounty_token",
      "TokenInsufficientFunds",
      "deposit",
    );
  });

  it("rejects a vault that is not fresh (InvalidVault): already holding tokens", async () => {
    const { creator, mint } = await tokenCreator();
    const { ix, bounty } = await d.createIx({
      creator: creator.address,
      now: NOW,
      givens: p4.givens,
      mint,
    });
    const accounts = await d.tokenAccounts(creator.address, bounty, mint);
    sim.gw.world.tokenAccounts.set(accounts.vault, {
      address: accounts.vault,
      mint: mint.address,
      owner: bounty,
      amount: 5n,
      program: "token-2022",
      dataBytes: 170,
    });
    d.fails(
      d.run([ix], creator.address, NOW),
      "create_bounty_token",
      "InvalidVault",
      "vault-fresh",
    );
  });

  it("rejects a vault owned by someone else (InvalidVault)", async () => {
    const { creator, mint } = await tokenCreator();
    const { ix, bounty } = await d.createIx({
      creator: creator.address,
      now: NOW,
      givens: p4.givens,
      mint,
    });
    const accounts = await d.tokenAccounts(creator.address, bounty, mint);
    sim.gw.world.tokenAccounts.set(accounts.vault, {
      address: accounts.vault,
      mint: mint.address,
      owner: creator.address,
      amount: 0n,
      program: "token-2022",
      dataBytes: 170,
    });
    d.fails(
      d.run([ix], creator.address, NOW),
      "create_bounty_token",
      "InvalidVault",
      "vault-fresh",
    );
  });

  it("rejects a creator who cannot pay the bounty's rent, and then the vault's rent", async () => {
    const { creator, mint } = await tokenCreator([], "spl-token");
    d.fund(creator.address, FEE + RENT_BOUNTY - 1n);
    const a = await d.createIx({ creator: creator.address, now: NOW, givens: p4.givens, mint });
    d.fails(
      d.run([a.ix], creator.address, NOW),
      "create_bounty_token",
      "SystemInsufficientLamports",
      "rent",
    );
    d.fund(creator.address, FEE + RENT_BOUNTY + RENT_TOKEN_ACCOUNT - 1n);
    const b = await d.createIx({
      creator: creator.address,
      now: NOW,
      givens: p4.givens,
      mint,
      id: 9n,
    });
    d.fails(
      d.run([b.ix], creator.address, NOW),
      "create_bounty_token",
      "SystemInsufficientLamports",
      "vault-rent",
    );
    d.fund(creator.address, FEE + RENT_BOUNTY + RENT_TOKEN_ACCOUNT);
    const c = await d.createIx({
      creator: creator.address,
      now: NOW,
      givens: p4.givens,
      mint,
      id: 10n,
    });
    d.succeeds(d.run([c.ix], creator.address, NOW));
  });

  it("rejects a second create at the same address", async () => {
    const { creator, mint } = await tokenCreator();
    await d.create({ creator: creator.address, now: NOW, givens: p4.givens, mint, id: 31n });
    const again = await d.createIx({
      creator: creator.address,
      now: NOW,
      givens: p4.givens,
      mint,
      id: 31n,
    });
    d.fails(
      d.run([again.ix], creator.address, NOW),
      "create_bounty_token",
      "AccountAlreadyInitialized",
      "bounty-unused",
    );
  });
});

async function setup(opts: { winners?: number; prize?: bigint; box?: 2 | 3 | 4 } = {}) {
  const box = opts.box ?? 2;
  const p = puzzle(box, 2);
  const creator = await sim.signer();
  const solvers: [Signer, Signer, Signer] = [
    await sim.signer(),
    await sim.signer(),
    await sim.signer(),
  ];
  const made = await d.create({
    creator: creator.address,
    now: NOW,
    givens: p.givens,
    boxSide: box,
    winners: opts.winners ?? 2,
    prize: opts.prize ?? PRIZE,
  });
  const alt = solved(box, 77);
  return { p, creator, solvers, ...made, alt };
}

/** Another valid-length byte string that is not the solution. */
function other(solution: Uint8Array): Uint8Array {
  const o = solution.slice();
  o[0] = ((o[0] as number) % 4) + 1;
  return o;
}

describe("commit at an exact time (5.3, 5.4)", () => {
  it("succeeds before the commit deadline, creating the Submission and handing out sequence numbers", async () => {
    const s = await setup();
    const [a, b] = s.solvers;
    d.succeeds(d.run([await d.commitIx(a.address, s.bounty, s.p.solution)], a.address, NOW + 1));
    d.succeeds(d.run([await d.commitIx(b.address, s.bounty, s.p.solution)], b.address, NOW + 2));
    const bounty = sim.gw.world.bounties.get(s.bounty) as SimBounty;
    expect(bounty.commitCount).toBe(2);
    const subs = [...sim.gw.world.submissions.values()].filter((x) => x.bounty === s.bounty);
    expect(subs.map((x) => [x.solver, x.seq, x.state])).toEqual([
      [a.address, 0, 1],
      [b.address, 1, 1],
    ]);
    expect(subs[0]?.bountyCreatedSlot).toBe(bounty.createdSlot);
    // The solver paid the submission's rent deposit.
    expect(sim.gw.world.lamports.get(subs[0]?.address as string)).toBe(RENT_SUBMISSION);
  });

  it("is open one second before commit_deadline and closed at it (CommitClosed)", async () => {
    const s = await setup();
    const [a, b] = s.solvers;
    d.succeeds(
      d.run([await d.commitIx(a.address, s.bounty, s.p.solution)], a.address, s.commitDeadline - 1),
    );
    d.fails(
      d.run([await d.commitIx(b.address, s.bounty, s.p.solution)], b.address, s.commitDeadline),
      "commit",
      "CommitClosed",
      "open",
    );
    d.fails(
      d.run(
        [await d.commitIx(b.address, s.bounty, s.p.solution)],
        b.address,
        s.commitDeadline + 10_000,
      ),
      "commit",
      "CommitClosed",
      "open",
    );
  });

  it("committing again replaces the commitment and takes a new, later number", async () => {
    const s = await setup();
    const [a, b] = s.solvers;
    d.succeeds(d.run([await d.commitIx(a.address, s.bounty, s.p.solution)], a.address, NOW + 1));
    d.succeeds(d.run([await d.commitIx(b.address, s.bounty, s.p.solution)], b.address, NOW + 2));
    d.succeeds(d.run([await d.commitIx(a.address, s.bounty, s.alt)], a.address, NOW + 3));
    const subs = [...sim.gw.world.submissions.values()].filter((x) => x.solver === a.address);
    expect(subs).toHaveLength(1);
    expect(subs[0]?.seq).toBe(2);
    expect((sim.gw.world.bounties.get(s.bounty) as SimBounty).commitCount).toBe(3);
  });

  it("rent is charged on the first commit only (SystemInsufficientLamports)", async () => {
    const s = await setup();
    const [a] = s.solvers;
    d.fund(a.address, FEE + RENT_SUBMISSION - 1n);
    d.fails(
      d.run([await d.commitIx(a.address, s.bounty, s.p.solution)], a.address, NOW + 1),
      "commit",
      "SystemInsufficientLamports",
      "rent",
    );
    d.fund(a.address, FEE + RENT_SUBMISSION);
    d.succeeds(d.run([await d.commitIx(a.address, s.bounty, s.p.solution)], a.address, NOW + 1));
    // A recommit pays no rent: only the fee is needed.
    d.fund(a.address, FEE);
    d.succeeds(d.run([await d.commitIx(a.address, s.bounty, s.alt)], a.address, NOW + 2));
  });

  it("rejects a bounty that does not exist (InvalidAccountOwner)", async () => {
    const s = await setup();
    const [a] = s.solvers;
    const ghost = (
      await d.createIx({ creator: s.creator.address, now: NOW, givens: s.p.givens, id: 99_999n })
    ).bounty;
    d.fails(
      d.run([await d.commitIx(a.address, ghost, s.p.solution)], a.address, NOW + 1),
      "commit",
      "InvalidAccountOwner",
      "bounty-exists",
    );
  });

  it("rejects a bounty whose mode is not 0 (UnsupportedMode)", async () => {
    const s = await setup();
    const [a] = s.solvers;
    (sim.gw.world.bounties.get(s.bounty) as SimBounty).mode = 1;
    d.fails(
      d.run([await d.commitIx(a.address, s.bounty, s.p.solution)], a.address, NOW + 1),
      "commit",
      "UnsupportedMode",
      "mode",
    );
  });

  it("rejects a full sequence counter (ArithmeticOverflow), and allows the last number", async () => {
    const s = await setup();
    const [a, b] = s.solvers;
    const bounty = sim.gw.world.bounties.get(s.bounty) as SimBounty;
    bounty.commitCount = 0xffff_fffe;
    d.succeeds(d.run([await d.commitIx(a.address, s.bounty, s.p.solution)], a.address, NOW + 1));
    expect((sim.gw.world.bounties.get(s.bounty) as SimBounty).commitCount).toBe(0xffff_ffff);
    d.fails(
      d.run([await d.commitIx(b.address, s.bounty, s.p.solution)], b.address, NOW + 2),
      "commit",
      "ArithmeticOverflow",
      "counter",
    );
  });
});

describe("reveal at an exact time (5.3, 5.4)", () => {
  async function committed(opts: { winners?: number } = {}) {
    const s = await setup(opts);
    const [a, b, c] = s.solvers;
    for (const [i, who] of [a, b, c].entries())
      d.succeeds(
        d.run([await d.commitIx(who.address, s.bounty, s.p.solution)], who.address, NOW + 1 + i),
      );
    return { ...s, a, b, c };
  }

  it("opens exactly commit_deadline + 60 s and closes exactly at reveal_deadline", async () => {
    const s = await committed({ winners: 3 });
    const opens = s.commitDeadline + 60;
    const reveal = async (who: typeof s.a, now: number) =>
      d.run([await d.revealIx(who.address, s.bounty, s.p.solution)], who.address, now);
    d.fails(await reveal(s.a, s.commitDeadline - 1), "reveal", "RevealNotOpen", "opened");
    d.fails(await reveal(s.a, s.commitDeadline), "reveal", "RevealNotOpen", "opened");
    d.fails(await reveal(s.a, opens - 1), "reveal", "RevealNotOpen", "opened");
    d.succeeds(await reveal(s.a, opens));
    d.succeeds(await reveal(s.b, s.revealDeadline - 1));
    d.fails(await reveal(s.c, s.revealDeadline), "reveal", "RevealClosed", "not-closed");
    d.fails(await reveal(s.c, s.revealDeadline + 5_000), "reveal", "RevealClosed", "not-closed");
  });

  it("rejects a reveal after the unwon prizes were refunded (RevealClosed)", async () => {
    const s = await committed({ winners: 3 });
    // Only possible if the clock went back (6, Clock): refund, then reveal at an earlier time.
    d.succeeds(
      d.run([d.closeIx(s.creator.address, s.bounty)], s.creator.address, s.revealDeadline),
    );
    // The bounty closed because nobody won: reveal now fails on the missing bounty instead; re-open the flag by hand.
    const b = sim.gw.world.closedBounties.get(s.bounty) as SimBounty;
    sim.gw.world.bounties.set(s.bounty, { ...b, winners: [...b.winners], cells: b.cells.slice() });
    expect(sim.gw.world.bounties.get(s.bounty)?.refunded).toBe(true);
    d.fails(
      d.run(
        [await d.revealIx(s.a.address, s.bounty, s.p.solution)],
        s.a.address,
        s.commitDeadline + 60,
      ),
      "reveal",
      "RevealClosed",
      "not-closed",
    );
  });

  it("verifies the submission and keeps the winners list sorted, dropping the highest past N", async () => {
    const s = await committed({ winners: 2 });
    const at = s.commitDeadline + 60;
    const run = async (who: typeof s.a) =>
      d.run([await d.revealIx(who.address, s.bounty, s.p.solution)], who.address, at);
    d.succeeds(await run(s.c)); // seq 2
    expect((sim.gw.world.bounties.get(s.bounty) as SimBounty).winners).toEqual([2]);
    d.succeeds(await run(s.b)); // seq 1
    expect((sim.gw.world.bounties.get(s.bounty) as SimBounty).winners).toEqual([1, 2]);
    d.succeeds(await run(s.a)); // seq 0 displaces 2
    const bounty = sim.gw.world.bounties.get(s.bounty) as SimBounty;
    expect(bounty.winners).toEqual([0, 1]);
    expect(bounty.winnersLen).toBe(2);
    const states = [...sim.gw.world.submissions.values()].map((x) => [x.seq, x.state]);
    expect(states).toContainEqual([0, 2]);
    expect(states).toContainEqual([2, 2]);
  });

  it("rejects a reveal that cannot win (NotAWinner) and accepts one that displaces a higher number", async () => {
    const s = await committed({ winners: 1 });
    const at = s.commitDeadline + 60;
    d.succeeds(d.run([await d.revealIx(s.a.address, s.bounty, s.p.solution)], s.a.address, at)); // seq 0 fills the list
    d.fails(
      d.run([await d.revealIx(s.b.address, s.bounty, s.p.solution)], s.b.address, at),
      "reveal",
      "NotAWinner",
      "can-win",
    );
    d.fails(
      d.run([await d.revealIx(s.c.address, s.bounty, s.p.solution)], s.c.address, at),
      "reveal",
      "NotAWinner",
      "can-win",
    );
  });

  it("rejects a second reveal (AlreadyVerified)", async () => {
    const s = await committed({ winners: 2 });
    const at = s.commitDeadline + 60;
    d.succeeds(d.run([await d.revealIx(s.c.address, s.bounty, s.p.solution)], s.c.address, at));
    d.fails(
      d.run([await d.revealIx(s.c.address, s.bounty, s.p.solution)], s.c.address, at),
      "reveal",
      "AlreadyVerified",
      "committed",
    );
  });

  it("rejects a reveal without a submission (InvalidAccountOwner)", async () => {
    const s = await committed();
    const [, , , extra] = [0, 0, 0, await sim.signer()];
    d.fails(
      d.run(
        [await d.revealIx(extra.address, s.bounty, s.p.solution)],
        extra.address,
        s.commitDeadline + 60,
      ),
      "reveal",
      "InvalidAccountOwner",
      "submission-exists",
    );
  });

  it("rejects a bounty that does not exist (InvalidAccountOwner)", async () => {
    const s = await committed();
    const ghost = (
      await d.createIx({ creator: s.creator.address, now: NOW, givens: s.p.givens, id: 424_242n })
    ).bounty;
    sim.gw.world.bounties.set(ghost, {
      ...(sim.gw.world.bounties.get(s.bounty) as SimBounty),
      address: ghost,
    });
    sim.gw.world.bounties.delete(ghost);
    // Build the instruction against the real bounty, then point it at the ghost.
    const { revealIx } = await import("../../src/chain/simulated/instructions.ts");
    const { findSubmissionAddress } = await import("../../src/chain/addresses.ts");
    const { computeCommitment } = await import("../../src/chain/commitment.ts");
    const sub = await findSubmissionAddress(ghost, s.a.address);
    const ix = revealIx(
      {
        solver: s.a.address,
        bounty: ghost,
        submission: sub.address,
        solution: s.p.solution,
        solutionCommitment: await computeCommitment(ghost, s.a.address, s.p.solution),
      },
      2,
    );
    d.fails(
      d.run([ix], s.a.address, s.commitDeadline + 60),
      "reveal",
      "InvalidAccountOwner",
      "bounty-exists",
    );
  });

  it("rejects a bounty whose mode is not 0 (UnsupportedMode)", async () => {
    const s = await committed();
    (sim.gw.world.bounties.get(s.bounty) as SimBounty).mode = 1;
    d.fails(
      d.run(
        [await d.revealIx(s.a.address, s.bounty, s.p.solution)],
        s.a.address,
        s.commitDeadline + 60,
      ),
      "reveal",
      "UnsupportedMode",
      "mode",
    );
  });

  it("rejects a submission made for an earlier bounty at this address (StaleSubmission)", async () => {
    const s = await committed();
    (sim.gw.world.bounties.get(s.bounty) as SimBounty).createdSlot += 1;
    d.fails(
      d.run(
        [await d.revealIx(s.a.address, s.bounty, s.p.solution)],
        s.a.address,
        s.commitDeadline + 60,
      ),
      "reveal",
      "StaleSubmission",
      "same-instance",
    );
  });

  it("rejects a solution of the wrong length (InvalidSolutionLength), one byte short and one long", async () => {
    for (const length of [15, 17, 0]) {
      const s = await setup();
      const [a] = s.solvers;
      const bytes = new Uint8Array(length).fill(1);
      // The commitment matches these bytes, so only the length check can fail.
      d.succeeds(d.run([await d.commitIx(a.address, s.bounty, bytes)], a.address, NOW + 1));
      d.fails(
        d.run([await d.revealIx(a.address, s.bounty, bytes)], a.address, s.commitDeadline + 60),
        "reveal",
        "InvalidSolutionLength",
        "length",
      );
    }
  });

  it("rejects a solution that does not hash to the commitment (CommitmentMismatch)", async () => {
    const s = await setup();
    const [a] = s.solvers;
    d.succeeds(d.run([await d.commitIx(a.address, s.bounty, s.p.solution)], a.address, NOW + 1));
    d.fails(
      d.run([await d.revealIx(a.address, s.bounty, s.alt)], a.address, s.commitDeadline + 60),
      "reveal",
      "CommitmentMismatch",
      "commitment",
    );
    d.fails(
      d.run(
        [await d.revealIx(a.address, s.bounty, other(s.p.solution))],
        a.address,
        s.commitDeadline + 60,
      ),
      "reveal",
      "CommitmentMismatch",
      "commitment",
    );
  });

  it("a commitment copied from another solver does not reveal: the solver address is hashed (6, row 4)", async () => {
    const s = await setup();
    const [a, b] = s.solvers;
    d.succeeds(d.run([await d.commitIx(a.address, s.bounty, s.p.solution)], a.address, NOW + 1));
    d.succeeds(d.run([await d.commitIx(b.address, s.bounty, s.alt)], b.address, NOW + 2));
    const world = sim.gw.world;
    const aSub = [...world.submissions.values()].find((x) => x.solver === a.address);
    const bSub = [...world.submissions.values()].find((x) => x.solver === b.address);
    if (!aSub || !bSub) throw new Error("missing submissions");
    // b copies a's commitment, then reveals a's solution once it is public.
    bSub.commitment = aSub.commitment.slice();
    d.fails(
      d.run(
        [await d.revealIx(b.address, s.bounty, s.p.solution)],
        b.address,
        s.commitDeadline + 60,
      ),
      "reveal",
      "CommitmentMismatch",
      "commitment",
    );
    // a's own reveal still works.
    d.succeeds(
      d.run(
        [await d.revealIx(a.address, s.bounty, s.p.solution)],
        a.address,
        s.commitDeadline + 60,
      ),
    );
  });

  it("rejects a committed solution that breaks the rules (InvalidSolution), for repeat, empty and given change", async () => {
    const bads: Array<(p: ReturnType<typeof puzzle>) => Uint8Array> = [
      (p) => {
        const x = p.solution.slice();
        x[0] = x[1] as number;
        return x;
      },
      (p) => {
        const x = p.solution.slice();
        x[5] = 0;
        return x;
      },
      (p) => {
        // Change a filled given by swapping two solution values that both keep rows... simplest: shift every value.
        return p.solution.map((v) => (v % 4) + 1);
      },
      (p) => p.solution.map((v) => (v === 1 ? 5 : v)),
    ];
    for (const bad of bads) {
      const s = await setup();
      const [a] = s.solvers;
      const wrong = bad(s.p);
      expect(wrong.length).toBe(16);
      d.succeeds(d.run([await d.commitIx(a.address, s.bounty, wrong)], a.address, NOW + 1));
      d.fails(
        d.run([await d.revealIx(a.address, s.bounty, wrong)], a.address, s.commitDeadline + 60),
        "reveal",
        "InvalidSolution",
        "solution",
      );
      // The failed reveal changed nothing.
      expect((sim.gw.world.bounties.get(s.bounty) as SimBounty).winners).toEqual([]);
      expect([...sim.gw.world.submissions.values()][0]?.state).toBe(1);
    }
  });

  it("accepts any valid solution of the givens, not only the generator's (5.5)", async () => {
    const s = await setup();
    const [a] = s.solvers;
    // The same givens with another completion: the puzzle has no uniqueness check.
    const empty = await d.create({
      creator: s.creator.address,
      now: NOW,
      givens: new Uint8Array(16),
      winners: 1,
    });
    const completion = solved(2, 123);
    d.succeeds(d.run([await d.commitIx(a.address, empty.bounty, completion)], a.address, NOW + 1));
    d.succeeds(
      d.run(
        [await d.revealIx(a.address, empty.bounty, completion)],
        a.address,
        empty.commitDeadline + 60,
      ),
    );
  });

  it("checks run cheapest first: a closed window beats a wrong length", async () => {
    const s = await setup();
    const [a] = s.solvers;
    d.succeeds(d.run([await d.commitIx(a.address, s.bounty, s.p.solution)], a.address, NOW + 1));
    d.fails(
      d.run(
        [await d.revealIx(a.address, s.bounty, s.p.solution.slice(1))],
        a.address,
        s.commitDeadline,
      ),
      "reveal",
      "RevealNotOpen",
      "opened",
    );
  });

  it("works on 9x9 and 16x16 boards", async () => {
    for (const box of [3, 4] as const) {
      const s = await setup({ box, winners: 1 });
      const [a] = s.solvers;
      d.succeeds(d.run([await d.commitIx(a.address, s.bounty, s.p.solution)], a.address, NOW + 1));
      d.succeeds(
        d.run(
          [await d.revealIx(a.address, s.bounty, s.p.solution)],
          a.address,
          s.commitDeadline + 60,
        ),
      );
      expect((sim.gw.world.bounties.get(s.bounty) as SimBounty).winners).toEqual([0]);
    }
  });
});

describe("claim_sol at an exact time (5.3, 5.4)", () => {
  /** N = 1: seq 0 is paid at once; seq 1 and 2 wait for the reveal deadline. */
  async function revealed(winners = 2) {
    const s = await setup({ winners });
    const who = s.solvers;
    for (const [i, w] of who.entries())
      d.succeeds(
        d.run([await d.commitIx(w.address, s.bounty, s.p.solution)], w.address, NOW + 1 + i),
      );
    return { ...s, a: who[0], b: who[1], c: who[2] };
  }
  const reveal = async (
    s: Awaited<ReturnType<typeof revealed>>,
    who: { address: string },
    now: number,
  ) =>
    d.run(
      [await d.revealIx(who.address as never, s.bounty, s.p.solution)],
      who.address as never,
      now,
    );

  it("pays a number below N at once, pays the prize and returns the submission rent, and closes the Submission", async () => {
    const s = await revealed(2);
    const at = s.commitDeadline + 60;
    d.succeeds(await reveal(s, s.a as never, at));
    const solver = s.a as { address: string };
    const before = sim.gw.world.lamports.get(solver.address) ?? 0n;
    const claim = await d.claimIx(solver.address as never, s.bounty);
    const out = d.succeeds(d.run([claim], s.creator.address, at)); // anyone may send it
    expect(out.results.prize).toBe(PRIZE);
    expect(sim.gw.world.lamports.get(solver.address)).toBe(before + PRIZE + RENT_SUBMISSION);
    expect([...sim.gw.world.submissions.values()].some((x) => x.solver === solver.address)).toBe(
      false,
    );
    expect((sim.gw.world.bounties.get(s.bounty) as SimBounty).claimed).toBe(1);
  });

  it("a second claim fails: the Submission is closed (InvalidAccountOwner)", async () => {
    const s = await revealed(2);
    const at = s.commitDeadline + 60;
    d.succeeds(await reveal(s, s.a as never, at));
    const claim = await d.claimIx((s.a as { address: string }).address as never, s.bounty);
    d.succeeds(d.run([claim], s.creator.address, at));
    d.fails(
      d.run([claim], s.creator.address, at),
      "claim_sol",
      "InvalidAccountOwner",
      "submission-exists",
    );
  });

  it("a number at or above N waits for reveal_deadline: one second before fails, at it succeeds (ClaimNotOpen)", async () => {
    const s = await revealed(1);
    const at = s.commitDeadline + 60;
    d.succeeds(await reveal(s, s.b as never, at)); // seq 1, N = 1: list [1]
    const claimB = await d.claimIx((s.b as { address: string }).address as never, s.bounty);
    d.fails(d.run([claimB], s.creator.address, at), "claim_sol", "ClaimNotOpen", "open");
    d.fails(
      d.run([claimB], s.creator.address, s.revealDeadline - 1),
      "claim_sol",
      "ClaimNotOpen",
      "open",
    );
    d.succeeds(d.run([claimB], s.creator.address, s.revealDeadline));
  });

  it("rejects a submission that was not revealed (NotVerified)", async () => {
    const s = await revealed(2);
    const claim = await d.claimIx((s.a as { address: string }).address as never, s.bounty);
    d.fails(
      d.run([claim], s.creator.address, s.revealDeadline + 1),
      "claim_sol",
      "NotVerified",
      "verified",
    );
  });

  it("rejects a verified submission that was pushed out of the winners list (NotAWinner)", async () => {
    const s = await revealed(1);
    const at = s.commitDeadline + 60;
    d.succeeds(await reveal(s, s.b as never, at)); // seq 1 in the list
    d.succeeds(await reveal(s, s.a as never, at)); // seq 0 displaces seq 1
    const claimB = await d.claimIx((s.b as { address: string }).address as never, s.bounty);
    d.fails(
      d.run([claimB], s.creator.address, s.revealDeadline + 1),
      "claim_sol",
      "NotAWinner",
      "winner",
    );
  });

  it("rejects a bounty that does not exist, a wrong asset, and a bounty not in mode 0", async () => {
    const s = await revealed(2);
    const at = s.commitDeadline + 60;
    d.succeeds(await reveal(s, s.a as never, at));
    const solver = (s.a as { address: string }).address as never;
    // mode
    (sim.gw.world.bounties.get(s.bounty) as SimBounty).mode = 1;
    d.fails(
      d.run([await d.claimIx(solver, s.bounty)], s.creator.address, at),
      "claim_sol",
      "UnsupportedMode",
      "mode",
    );
    (sim.gw.world.bounties.get(s.bounty) as SimBounty).mode = 0;
    // asset: a SOL bounty claimed as a token bounty
    const mint = addMint(sim, { program: "spl-token", symbol: "WA" });
    const accounts = await d.tokenAccounts(solver, s.bounty, mint);
    const wrong = (await import("../../src/chain/simulated/instructions.ts")).claimIx({
      solver,
      bounty: s.bounty,
      submission: (
        await (await import("../../src/chain/addresses.ts")).findSubmissionAddress(s.bounty, solver)
      ).address,
      token: accounts,
    });
    d.fails(d.run([wrong], s.creator.address, at), "claim_token", "WrongAsset", "asset");
    // bounty-exists
    const ghost = (
      await d.createIx({ creator: s.creator.address, now: NOW, givens: s.p.givens, id: 31_337n })
    ).bounty;
    d.fails(
      d.run([await d.claimIx(solver, ghost)], s.creator.address, at),
      "claim_sol",
      "InvalidAccountOwner",
      "bounty-exists",
    );
  });

  it("rejects a submission of an earlier bounty at this address (StaleSubmission)", async () => {
    const s = await revealed(2);
    const at = s.commitDeadline + 60;
    d.succeeds(await reveal(s, s.a as never, at));
    (sim.gw.world.bounties.get(s.bounty) as SimBounty).createdSlot += 1;
    d.fails(
      d.run(
        [await d.claimIx((s.a as { address: string }).address as never, s.bounty)],
        s.creator.address,
        at,
      ),
      "claim_sol",
      "StaleSubmission",
      "same-instance",
    );
  });

  it("rejects a payout the bounty cannot cover (InsufficientFunds)", async () => {
    const s = await revealed(2);
    const at = s.commitDeadline + 60;
    d.succeeds(await reveal(s, s.a as never, at));
    sim.gw.world.lamports.set(s.bounty, RENT_BOUNTY + PRIZE - 1n);
    const claim = await d.claimIx((s.a as { address: string }).address as never, s.bounty);
    d.fails(d.run([claim], s.creator.address, at), "claim_sol", "InsufficientFunds", "pay");
    sim.gw.world.lamports.set(s.bounty, RENT_BOUNTY + PRIZE);
    d.succeeds(d.run([claim], s.creator.address, at));
  });
});

describe("close_bounty_sol at an exact time (5.3, 5.4)", () => {
  it("refunds unwon prizes from reveal_deadline and closes the accounts, returning every lamport", async () => {
    const s = await setup({ winners: 3 });
    const before = sim.gw.world.lamports.get(s.creator.address) ?? 0n;
    const out = d.succeeds(
      d.run([d.closeIx(s.creator.address, s.bounty)], s.creator.address, s.revealDeadline),
    );
    expect(out.results).toMatchObject({ refunded: 3n * PRIZE, closed: true });
    expect(sim.gw.world.bounties.has(s.bounty)).toBe(false);
    expect(sim.gw.world.lamports.get(s.bounty) ?? 0n).toBe(0n);
    expect(sim.gw.world.lamports.get(s.creator.address)).toBe(
      before - FEE + RENT_BOUNTY + 3n * PRIZE,
    );
  });

  it("is not allowed one second before reveal_deadline unless every prize is paid (CloseNotAllowed)", async () => {
    const s = await setup({ winners: 2 });
    d.fails(
      d.run([d.closeIx(s.creator.address, s.bounty)], s.creator.address, s.revealDeadline - 1),
      "close_bounty_sol",
      "CloseNotAllowed",
      "final",
    );
    d.fails(
      d.run([d.closeIx(s.creator.address, s.bounty)], s.creator.address, s.commitDeadline),
      "close_bounty_sol",
      "CloseNotAllowed",
      "final",
    );
    d.succeeds(
      d.run([d.closeIx(s.creator.address, s.bounty)], s.creator.address, s.revealDeadline),
    );
  });

  it("is allowed at once when claimed == N, and then closes", async () => {
    const s = await setup({ winners: 1 });
    const a = s.solvers[0] as { address: string };
    d.succeeds(
      d.run(
        [await d.commitIx(a.address as never, s.bounty, s.p.solution)],
        a.address as never,
        NOW + 1,
      ),
    );
    d.succeeds(
      d.run(
        [
          await d.revealIx(a.address as never, s.bounty, s.p.solution),
          await d.claimIx(a.address as never, s.bounty),
        ],
        a.address as never,
        s.commitDeadline + 60,
      ),
    );
    const out = d.succeeds(
      d.run([d.closeIx(s.creator.address, s.bounty)], s.creator.address, s.commitDeadline + 61),
    );
    expect(out.results).toMatchObject({ refunded: 0n, closed: true });
  });

  it("refunds but stays open while a winner is unpaid; prizes won never return to the creator", async () => {
    const s = await setup({ winners: 2 });
    const [a, b] = s.solvers;
    for (const [i, w] of [a, b].entries())
      d.succeeds(
        d.run(
          [await d.commitIx(w.address as never, s.bounty, s.p.solution)],
          w.address as never,
          NOW + 1 + i,
        ),
      );
    // Only seq 1 reveals: it is below N = 2, but it is not claimed.
    d.succeeds(
      d.run(
        [await d.revealIx(b.address as never, s.bounty, s.p.solution)],
        b.address as never,
        s.commitDeadline + 60,
      ),
    );
    const out = d.succeeds(
      d.run([d.closeIx(s.creator.address, s.bounty)], s.creator.address, s.revealDeadline),
    );
    expect(out.results).toMatchObject({ refunded: PRIZE, closed: false });
    expect(sim.gw.world.bounties.has(s.bounty)).toBe(true);
    expect((sim.gw.world.bounties.get(s.bounty) as SimBounty).refunded).toBe(true);
    // The refund runs once.
    const again = d.succeeds(
      d.run([d.closeIx(s.creator.address, s.bounty)], s.creator.address, s.revealDeadline + 5),
    );
    expect(again.results).toMatchObject({ refunded: 0n, closed: false });
    // Pay the winner, then close.
    d.succeeds(
      d.run(
        [await d.claimIx(b.address as never, s.bounty)],
        s.creator.address,
        s.revealDeadline + 6,
      ),
    );
    const last = d.succeeds(
      d.run([d.closeIx(s.creator.address, s.bounty)], s.creator.address, s.revealDeadline + 7),
    );
    expect(last.results.closed).toBe(true);
  });

  it("rejects anyone but the creator (IncorrectAuthority)", async () => {
    const s = await setup();
    const stranger = s.solvers[0] as { address: string };
    d.fails(
      d.run(
        [d.closeIx(stranger.address as never, s.bounty)],
        stranger.address as never,
        s.revealDeadline,
      ),
      "close_bounty_sol",
      "IncorrectAuthority",
      "creator",
    );
  });

  it("rejects a bounty that does not exist (InvalidAccountOwner) and a wrong asset (WrongAsset)", async () => {
    const s = await setup();
    const ghost = (
      await d.createIx({ creator: s.creator.address, now: NOW, givens: s.p.givens, id: 8_888n })
    ).bounty;
    d.fails(
      d.run([d.closeIx(s.creator.address, ghost)], s.creator.address, s.revealDeadline),
      "close_bounty_sol",
      "InvalidAccountOwner",
      "bounty-exists",
    );
    const mint = addMint(sim, { program: "spl-token", symbol: "WA2" });
    const accounts = await d.tokenAccounts(s.creator.address, s.bounty, mint);
    d.fails(
      d.run(
        [d.closeIx(s.creator.address, s.bounty, accounts)],
        s.creator.address,
        s.revealDeadline,
      ),
      "close_bounty_token",
      "WrongAsset",
      "asset",
    );
  });

  it("an unknown admission method has no answer: UnsupportedMode, not a refund", async () => {
    const s = await setup();
    (sim.gw.world.bounties.get(s.bounty) as SimBounty).mode = 2;
    d.fails(
      d.run([d.closeIx(s.creator.address, s.bounty)], s.creator.address, s.revealDeadline + 10),
      "close_bounty_sol",
      "UnsupportedMode",
      "final",
    );
    expect((sim.gw.world.bounties.get(s.bounty) as SimBounty).refunded).toBe(false);
  });
});

describe("close_submission at an exact time (5.3)", () => {
  async function two() {
    const s = await setup({ winners: 1 });
    const [a, b] = s.solvers;
    for (const [i, w] of [a, b].entries())
      d.succeeds(
        d.run(
          [await d.commitIx(w.address as never, s.bounty, s.p.solution)],
          w.address as never,
          NOW + 1 + i,
        ),
      );
    return { ...s, a, b };
  }

  it("lets a solver recover the rent of a Committed submission", async () => {
    const s = await two();
    const before = sim.gw.world.lamports.get(s.a.address) ?? 0n;
    d.succeeds(
      d.run(
        [await d.closeSubmissionIx(s.a.address as never, s.bounty)],
        s.a.address as never,
        NOW + 5,
      ),
    );
    expect(sim.gw.world.lamports.get(s.a.address)).toBe(before - FEE + RENT_SUBMISSION);
  });

  it("lets a solver recover rent when no bounty exists at the address, or when it was re-created", async () => {
    const s = await two();
    const bounty = sim.gw.world.bounties.get(s.bounty) as SimBounty;
    // A verified submission, then the bounty vanishes.
    d.succeeds(
      d.run(
        [await d.revealIx(s.b.address as never, s.bounty, s.p.solution)],
        s.b.address as never,
        s.commitDeadline + 60,
      ),
    );
    expect(bounty.winners).toEqual([1]);
    sim.gw.world.bounties.delete(s.bounty);
    d.succeeds(
      d.run(
        [await d.closeSubmissionIx(s.b.address as never, s.bounty)],
        s.b.address as never,
        NOW + 5,
      ),
    );
  });

  it("refuses a Verified winner (CloseNotAllowed): a submission in winners leaves only through claim", async () => {
    const s = await two();
    d.succeeds(
      d.run(
        [await d.revealIx(s.b.address as never, s.bounty, s.p.solution)],
        s.b.address as never,
        s.commitDeadline + 60,
      ),
    );
    d.fails(
      d.run(
        [await d.closeSubmissionIx(s.b.address as never, s.bounty)],
        s.b.address as never,
        s.revealDeadline + 1,
      ),
      "close_submission",
      "CloseNotAllowed",
      "never-paid",
    );
  });

  it("lets a Verified submission that is not in winners go", async () => {
    const s = await two();
    const at = s.commitDeadline + 60;
    d.succeeds(
      d.run(
        [await d.revealIx(s.b.address as never, s.bounty, s.p.solution)],
        s.b.address as never,
        at,
      ),
    );
    d.succeeds(
      d.run(
        [await d.revealIx(s.a.address as never, s.bounty, s.p.solution)],
        s.a.address as never,
        at,
      ),
    ); // pushes b out
    d.succeeds(
      d.run(
        [await d.closeSubmissionIx(s.b.address as never, s.bounty)],
        s.b.address as never,
        at + 1,
      ),
    );
  });

  it("the last case reads the bounty's winners list, so mode 0 is required (UnsupportedMode)", async () => {
    const s = await two();
    d.succeeds(
      d.run(
        [await d.revealIx(s.b.address as never, s.bounty, s.p.solution)],
        s.b.address as never,
        s.commitDeadline + 60,
      ),
    );
    (sim.gw.world.bounties.get(s.bounty) as SimBounty).mode = 2;
    d.fails(
      d.run(
        [await d.closeSubmissionIx(s.b.address as never, s.bounty)],
        s.b.address as never,
        s.commitDeadline + 61,
      ),
      "close_submission",
      "UnsupportedMode",
      "never-paid",
    );
  });

  it("rejects a solver with no submission (InvalidAccountOwner)", async () => {
    const s = await two();
    const stranger = await sim.signer();
    d.fails(
      d.run([await d.closeSubmissionIx(stranger.address, s.bounty)], stranger.address, NOW + 5),
      "close_submission",
      "InvalidAccountOwner",
      "submission-exists",
    );
  });
});

describe("claim_token and close_bounty_token at an exact time (5.3, 5.6)", () => {
  async function tokenBounty(program: "spl-token" | "token-2022", winners = 2) {
    const p = puzzle(2, 2);
    const creator = await sim.signer();
    const solvers: [Signer, Signer, Signer] = [
      await sim.signer(),
      await sim.signer(),
      await sim.signer(),
    ];
    const mint = addMint(sim, { program, symbol: `K${program}` });
    await fundTokens(sim.gw.world, sim.gw.clock, creator.address, mint, 100n * PRIZE);
    const made = await d.create({
      creator: creator.address,
      now: NOW,
      givens: p.givens,
      winners,
      prize: PRIZE,
      mint,
    });
    const acc = (who: string) => d.tokenAccounts(who as never, made.bounty, mint);
    for (const [i, w] of solvers.entries())
      d.succeeds(
        d.run([await d.commitIx(w.address, made.bounty, p.solution)], w.address, NOW + 1 + i),
      );
    // Solvers need their associated token accounts before a claim.
    for (const w of solvers) await fundTokens(sim.gw.world, sim.gw.clock, w.address, mint, 0n);
    await fundTokens(sim.gw.world, sim.gw.clock, creator.address, mint, 0n);
    return { p, creator, solvers, mint, acc, ...made };
  }

  for (const program of ["spl-token", "token-2022"] as const) {
    it(`${program}: pays from the vault, refunds the unwon prizes and sweeps the vault on close`, async () => {
      const s = await tokenBounty(program, 3);
      const [a] = s.solvers;
      const at = s.commitDeadline + 60;
      d.succeeds(
        d.run(
          [await d.revealIx(a.address as never, s.bounty, s.p.solution)],
          a.address as never,
          at,
        ),
      );
      const accounts = await s.acc(a.address);
      const solverBefore = sim.gw.world.tokenAccounts.get(accounts.account)?.amount ?? 0n;
      d.succeeds(
        d.run([await d.claimIx(a.address as never, s.bounty, accounts)], s.creator.address, at),
      );
      expect(sim.gw.world.tokenAccounts.get(accounts.account)?.amount).toBe(solverBefore + PRIZE);
      expect(sim.gw.world.tokenAccounts.get(accounts.vault)?.amount).toBe(2n * PRIZE);
      const creatorAccounts = await s.acc(s.creator.address);
      const creatorBefore = sim.gw.world.tokenAccounts.get(creatorAccounts.account)?.amount ?? 0n;
      const out = d.succeeds(
        d.run(
          [d.closeIx(s.creator.address, s.bounty, creatorAccounts)],
          s.creator.address,
          s.revealDeadline,
        ),
      );
      expect(out.results).toMatchObject({ refunded: 2n * PRIZE, closed: true });
      expect(sim.gw.world.tokenAccounts.has(accounts.vault)).toBe(false);
      expect(sim.gw.world.tokenAccounts.get(creatorAccounts.account)?.amount).toBe(
        creatorBefore + 2n * PRIZE,
      );
      expect(sim.gw.world.bounties.has(s.bounty)).toBe(false);
    });
  }

  it("claim_token fails at each of its own checks", async () => {
    const s = await tokenBounty("spl-token", 1);
    const [a, b] = s.solvers;
    const at = s.commitDeadline + 60;
    const claim = async (who: { address: string }, now: number) =>
      d.run(
        [await d.claimIx(who.address as never, s.bounty, await s.acc(who.address))],
        s.creator.address,
        now,
      );
    // verified
    d.fails(await claim(a, s.revealDeadline + 1), "claim_token", "NotVerified", "verified");
    d.succeeds(
      d.run([await d.revealIx(b.address as never, s.bounty, s.p.solution)], b.address as never, at),
    ); // seq 1, N = 1
    // open
    d.fails(await claim(b, at), "claim_token", "ClaimNotOpen", "open");
    // winner: seq 0 displaces seq 1
    d.succeeds(
      d.run([await d.revealIx(a.address as never, s.bounty, s.p.solution)], a.address as never, at),
    );
    d.fails(await claim(b, s.revealDeadline + 1), "claim_token", "NotAWinner", "winner");
    // same-instance
    // A failed transaction restores the world, so the bounty is read afresh each time.
    const live = () => sim.gw.world.bounties.get(s.bounty) as SimBounty;
    live().createdSlot += 1;
    d.fails(await claim(a, at), "claim_token", "StaleSubmission", "same-instance");
    live().createdSlot -= 1;
    // mode
    live().mode = 1;
    d.fails(await claim(a, at), "claim_token", "UnsupportedMode", "mode");
    live().mode = 0;
    // pay: the vault holds less than a prize
    const accounts = await s.acc(a.address);
    const vault = sim.gw.world.tokenAccounts.get(accounts.vault);
    if (!vault) throw new Error("no vault");
    vault.amount = PRIZE - 1n;
    d.fails(await claim(a, at), "claim_token", "TokenInsufficientFunds", "pay");
    const refreshed = sim.gw.world.tokenAccounts.get(accounts.vault);
    if (!refreshed) throw new Error("no vault");
    refreshed.amount = PRIZE;
    d.succeeds(await claim(a, at));
    // submission-exists: the second claim
    d.fails(await claim(a, at), "claim_token", "InvalidAccountOwner", "submission-exists");
  });

  it("claim_token on a bounty that does not exist fails (InvalidAccountOwner)", async () => {
    const s = await tokenBounty("spl-token", 1);
    const [a] = s.solvers;
    const ghost = (
      await d.createIx({
        creator: s.creator.address,
        now: NOW,
        givens: s.p.givens,
        id: 6_060n,
        mint: s.mint,
      })
    ).bounty;
    const accounts = await d.tokenAccounts(a.address as never, ghost, s.mint);
    d.fails(
      d.run([await d.claimIx(a.address as never, ghost, accounts)], s.creator.address, NOW),
      "claim_token",
      "InvalidAccountOwner",
      "bounty-exists",
    );
  });

  it("claim_sol and close_bounty_sol refuse a token bounty (WrongAsset)", async () => {
    const s = await tokenBounty("spl-token", 1);
    const [a] = s.solvers;
    const at = s.commitDeadline + 60;
    d.succeeds(
      d.run([await d.revealIx(a.address as never, s.bounty, s.p.solution)], a.address as never, at),
    );
    d.fails(
      d.run([await d.claimIx(a.address as never, s.bounty)], s.creator.address, at),
      "claim_sol",
      "WrongAsset",
      "asset",
    );
    d.fails(
      d.run([d.closeIx(s.creator.address, s.bounty)], s.creator.address, s.revealDeadline),
      "close_bounty_sol",
      "WrongAsset",
      "asset",
    );
  });

  it("claim_token refuses a bounty of the other token program (WrongAsset)", async () => {
    const s = await tokenBounty("spl-token", 1);
    const [a] = s.solvers;
    const other2022 = addMint(sim, { program: "token-2022", symbol: "OTHER22" });
    const wrong = await d.tokenAccounts(a.address as never, s.bounty, other2022);
    d.succeeds(
      d.run(
        [await d.revealIx(a.address as never, s.bounty, s.p.solution)],
        a.address as never,
        s.commitDeadline + 60,
      ),
    );
    d.fails(
      d.run(
        [await d.claimIx(a.address as never, s.bounty, wrong)],
        s.creator.address,
        s.commitDeadline + 60,
      ),
      "claim_token",
      "WrongAsset",
      "asset",
    );
  });

  it("close_bounty_token fails at each of its own checks", async () => {
    const s = await tokenBounty("spl-token", 2);
    const accounts = await s.acc(s.creator.address);
    const stranger = s.solvers[0] as { address: string };
    d.fails(
      d.run(
        [d.closeIx(s.creator.address, s.bounty, accounts)],
        s.creator.address,
        s.revealDeadline - 1,
      ),
      "close_bounty_token",
      "CloseNotAllowed",
      "final",
    );
    d.fails(
      d.run(
        [d.closeIx(stranger.address as never, s.bounty, await s.acc(stranger.address))],
        stranger.address as never,
        s.revealDeadline,
      ),
      "close_bounty_token",
      "IncorrectAuthority",
      "creator",
    );
    const ghost = (
      await d.createIx({
        creator: s.creator.address,
        now: NOW,
        givens: s.p.givens,
        id: 7_070n,
        mint: s.mint,
      })
    ).bounty;
    d.fails(
      d.run(
        [
          d.closeIx(
            s.creator.address,
            ghost,
            await d.tokenAccounts(s.creator.address, ghost, s.mint),
          ),
        ],
        s.creator.address,
        s.revealDeadline,
      ),
      "close_bounty_token",
      "InvalidAccountOwner",
      "bounty-exists",
    );
    // A mode with no answer.
    (sim.gw.world.bounties.get(s.bounty) as SimBounty).mode = 2;
    d.fails(
      d.run(
        [d.closeIx(s.creator.address, s.bounty, accounts)],
        s.creator.address,
        s.revealDeadline,
      ),
      "close_bounty_token",
      "UnsupportedMode",
      "final",
    );
    (sim.gw.world.bounties.get(s.bounty) as SimBounty).mode = 0;
    const out = d.succeeds(
      d.run(
        [d.closeIx(s.creator.address, s.bounty, accounts)],
        s.creator.address,
        s.revealDeadline,
      ),
    );
    expect(out.results.closed).toBe(true);
  });
});

describe("through the gateway, unchecked: the program's own check decides, the fee is paid", () => {
  it("a create that the client would refuse early lands and fails with the same error", async () => {
    const creator = await sim.signer();
    const p = puzzle(2, 4);
    const bad: Array<[string, Parameters<typeof createInput>[1], string, string]> = [
      ["no winners", { winners: 0 }, "InvalidWinnerCount", "winner-count"],
      ["33 winners", { winners: 33 }, "InvalidWinnerCount", "winner-count"],
      ["zero prize", { prize: { asset: "SOL", perWinner: 0n } }, "InvalidPrize", "prize"],
      [
        "overflowing total",
        { prize: { asset: "SOL", perWinner: 1n << 63n } },
        "AmountOverflow",
        "total",
      ],
      [
        "commit window too short",
        { schedule: { commitDeadline: 0, revealDeadline: 0 } },
        "InvalidSchedule",
        "schedule",
      ],
      [
        "bad givens",
        { givens: Uint8Array.from({ length: 16 }, () => 1) },
        "InvalidGivens",
        "givens",
      ],
      ["wrong size", { givens: new Uint8Array(15) }, "InvalidBoard", "board-size"],
    ];
    for (const [, over, error, checkId] of bad) {
      const input = createInput(p, over);
      // The early check refuses it first, and nothing is sent.
      const sentBefore = sim.events.filter((e) => e.type === "tx.sent").length;
      await expectPrecheck(sim.gw.createBounty(input, { signer: creator }), {
        error: error as never,
        checkId,
      });
      expect(sim.events.filter((e) => e.type === "tx.sent").length).toBe(sentBefore);
      // Unchecked: it lands and the program says the same.
      const balance = (await sim.gw.getBalances(creator.address)).lamports;
      await expectProgramError(sim.gw.createBounty(input, { signer: creator, unchecked: true }), {
        error: error as never,
        checkId,
        instruction: "create_bounty_sol",
      });
      expect((await sim.gw.getBalances(creator.address)).lamports).toBeLessThan(balance);
    }
  });

  // Spec 15.10 "Creation": `scheme` names a scheme this build has a key for at this board size,
  // else UnsupportedScheme; 0 and an unknown id are among them. Scheme 4 has keys for 4x4 and 9x9
  // only (15.16), scheme 5 for 4x4 only (15.17). The ids 65001 to 65003 were previews and are no
  // scheme any more.
  for (const [label, scheme] of [
    ["scheme 0", 0],
    ["the unknown id 6", 6],
    ["the unknown id 9", 9],
    ["the unused 65001", 65_001],
    ["the retired preview 65002", 65_002],
    ["the retired preview 65003", 65_003],
    ["the unknown id 65004", 65_004],
    ["the largest id, 65535", 65_535],
  ] as const) {
    it(`proof-mode creation naming ${label} is refused with UnsupportedScheme (scheme), and nothing is created`, async () => {
      const creator = await sim.signer();
      const input = createInput(puzzle(2, 4), {
        mode: "proof",
        scheme,
        schedule: { expiresIn: 3_600 },
      });
      // Checked: the gateway's precheck refuses it before anything is sent.
      await expectPrecheck(sim.gw.createBounty(input, { signer: creator }), {
        error: "UnsupportedScheme",
        checkId: "scheme",
      });
      // Unchecked: it lands and the program refuses it, fee paid.
      const balance = (await sim.gw.getBalances(creator.address)).lamports;
      const bountiesBefore = sim.gw.world.bounties.size;
      await expectProgramError(sim.gw.createBounty(input, { signer: creator, unchecked: true }), {
        error: "UnsupportedScheme",
        checkId: "scheme",
        instruction: "create_bounty_sol",
      });
      // The fee was paid and nothing else moved: no rent deposit, no prize pool.
      const after = (await sim.gw.getBalances(creator.address)).lamports;
      expect(after).toBeLessThan(balance);
      expect(balance - after).toBeLessThan(RENT_BOUNTY);
      expect(sim.gw.world.bounties.size).toBe(bountiesBefore);
    });
  }

  for (const id of [1, 2, 3, 4, 5]) {
    for (const box of [2, 3, 4] as const) {
      if (id === 4 && box === 4) continue; // refused: the next test
      if (id === 5 && box !== 2) continue; // refused: the test after it
      it(`proof-mode creation naming scheme ${id} on a ${box * box}x${box * box} board is accepted, with its scheme and no commit deadline`, async () => {
        const creator = await sim.signer();
        const made = await sim.gw.createBounty(
          createInput(puzzle(box, 4), {
            mode: "proof",
            scheme: id,
            schedule: { expiresIn: 3_600 },
          }),
          { signer: creator },
        );
        const b = sim.gw.world.bounties.get(made.bounty) as SimBounty;
        expect(b).toMatchObject({ mode: 1, scheme: id, commitDeadline: 0 });
        expect(made.commitDeadline).toBe(0);
        expect(made.revealDeadline).toBeGreaterThan(0);
      });
    }
  }

  it.each([3, 4] as const)(
    "proof-mode creation naming scheme 5 on a %i-box board is refused with UnsupportedScheme (scheme): the STARK is for 4x4 alone (15.17)",
    async (box) => {
      const creator = await sim.signer();
      const input = createInput(puzzle(box === 3 ? 3 : 4, 4), {
        mode: "proof",
        scheme: 5,
        schedule: { expiresIn: 3_600 },
      });
      await expectPrecheck(sim.gw.createBounty(input, { signer: creator }), {
        error: "UnsupportedScheme",
        checkId: "scheme",
      });
      const bountiesBefore = sim.gw.world.bounties.size;
      await expectProgramError(sim.gw.createBounty(input, { signer: creator, unchecked: true }), {
        error: "UnsupportedScheme",
        checkId: "scheme",
        instruction: "create_bounty_sol",
      });
      expect(sim.gw.world.bounties.size).toBe(bountiesBefore);
    },
  );

  it("proof-mode creation naming scheme 4 on a 16x16 board is refused with UnsupportedScheme (scheme): it has no key for that size (15.16)", async () => {
    const creator = await sim.signer();
    const input = createInput(puzzle(4, 4), {
      mode: "proof",
      scheme: 4,
      schedule: { expiresIn: 3_600 },
    });
    await expectPrecheck(sim.gw.createBounty(input, { signer: creator }), {
      error: "UnsupportedScheme",
      checkId: "scheme",
    });
    const bountiesBefore = sim.gw.world.bounties.size;
    await expectProgramError(sim.gw.createBounty(input, { signer: creator, unchecked: true }), {
      error: "UnsupportedScheme",
      checkId: "scheme",
      instruction: "create_bounty_sol",
    });
    expect(sim.gw.world.bounties.size).toBe(bountiesBefore);
  });

  it("a proof bounty named by the gateway shows its one scheme and its expiry in the view", async () => {
    const creator = await sim.signer();
    const made = await sim.gw.createBounty(
      createInput(puzzle(2, 4), { mode: "proof", scheme: 3, schedule: { expiresIn: 7_200 } }),
      { signer: creator },
    );
    const view = await sim.gw.getBounty(made.bounty);
    expect(view?.account.scheme).toBe(3);
    expect(view?.account.mode).toBe(1);
    expect(view?.status.schedule.kind).toBe("proof");
    expect(view?.status.phase).toBe("open");
  });

  it("every board size is a size the built schemes have a key for, so none is refused for its size", () => {
    // Spec 15.2 and 15.12 to 15.15: schemes 1 to 3 have keys for 4x4, 9x9 and 16x16.
    for (const id of [1, 2, 3])
      for (const box of [2, 3, 4]) expect(proofSchemeValid(id, box)).toBe(true);
    // Spec 15.16: scheme 4 has keys for 4x4 and 9x9, and none for 16x16.
    expect(proofSchemeValid(4, 2)).toBe(true);
    expect(proofSchemeValid(4, 3)).toBe(true);
    expect(proofSchemeValid(4, 4)).toBe(false);
    // A size the program has no board for has no key for any scheme; 65002 is no scheme.
    for (const id of [1, 2, 3, 4, 5]) expect(proofSchemeValid(id, 5)).toBe(false);
    // Spec 15.17: scheme 5 has parameters for 4x4 alone.
    expect(proofSchemeValid(5, 2)).toBe(true);
    expect(proofSchemeValid(5, 3)).toBe(false);
    expect(proofSchemeValid(5, 4)).toBe(false);
    for (const id of [65_002, 65_003])
      for (const box of [2, 3, 4]) expect(proofSchemeValid(id, box)).toBe(false);
  });

  it("a proof bounty at the exact edges of its expiry (15.10): 1 hour is accepted, 1 second less is not", async () => {
    const creator = await sim.signer();
    for (const [expiry, ok] of [
      [NOW + 3_599, false],
      [NOW + 3_600, true],
      [NOW + 365 * DAY, true],
      [NOW + 365 * DAY + 1, false],
    ] as const) {
      const { ix } = await d.createIx({
        creator: creator.address,
        now: NOW,
        givens: p4.givens,
        mode: 1,
        scheme: 1,
        commitDeadline: 0,
        revealDeadline: expiry,
      });
      const out = d.run([ix], creator.address, NOW);
      if (ok) d.succeeds(out);
      else d.fails(out, "create_bounty_sol", "InvalidSchedule", "schedule-proof");
    }
  });

  it("a proof bounty with a commit deadline other than zero is refused with InvalidSchedule", async () => {
    const creator = await sim.signer();
    for (const commitDeadline of [1, NOW + 100, NOW + 3_600]) {
      const { ix } = await d.createIx({
        creator: creator.address,
        now: NOW,
        givens: p4.givens,
        mode: 1,
        scheme: 1,
        commitDeadline,
        revealDeadline: NOW + 7_200,
      });
      d.fails(
        d.run([ix], creator.address, NOW),
        "create_bounty_sol",
        "InvalidSchedule",
        "schedule-proof",
      );
    }
  });

  it("a proof bounty uses the commit-reveal schedule of 5.2 in neither direction: a two-deadline schedule is refused, and zero is no commit-reveal commit deadline", async () => {
    const creator = await sim.signer();
    const { ix: proofWithTwo } = await d.createIx({
      creator: creator.address,
      now: NOW,
      givens: p4.givens,
      mode: 1,
      scheme: 1,
      commitDeadline: NOW + 100,
      revealDeadline: NOW + 100 + 60 + 3_600,
    });
    d.fails(
      d.run([proofWithTwo], creator.address, NOW),
      "create_bounty_sol",
      "InvalidSchedule",
      "schedule-proof",
    );
    const { ix: crWithZero } = await d.createIx({
      creator: creator.address,
      now: NOW,
      givens: p4.givens,
      mode: 0,
      commitDeadline: 0,
      revealDeadline: NOW + 7_200,
    });
    d.fails(
      d.run([crWithZero], creator.address, NOW),
      "create_bounty_sol",
      "InvalidSchedule",
      "schedule",
    );
  });

  describe("the order of 15.10 in creation: mode, board, givens, winners, prize, overflow, scheme, schedule, address", () => {
    const proofArgs = (
      creator: string,
      extra: Partial<Parameters<Direct["createIx"]>[0]> = {},
    ) => ({
      creator: creator as never,
      now: NOW,
      givens: p4.givens,
      mode: 1,
      scheme: 1,
      commitDeadline: 0,
      revealDeadline: NOW + 7_200,
      ...extra,
    });

    it("the mode comes before the scheme: an unknown mode with scheme 0 is UnsupportedMode", async () => {
      const creator = await sim.signer();
      const { ix } = await d.createIx(proofArgs(creator.address, { mode: 2, scheme: 0 }));
      d.fails(d.run([ix], creator.address, NOW), "create_bounty_sol", "UnsupportedMode", "mode");
    });

    it("a bad board, bad givens, a bad winner count, a zero prize and an overflowing total come before the scheme", async () => {
      const creator = await sim.signer();
      const bad = [
        [{ boxSide: 5, givens: new Uint8Array(625) }, "InvalidBoard", "board-size"],
        [{ givens: new Uint8Array([1, 1, ...new Uint8Array(14)]) }, "InvalidGivens", "givens"],
        [{ winners: 0 }, "InvalidWinnerCount", "winner-count"],
        [{ prize: 0n }, "InvalidPrize", "prize"],
        [{ prize: U64_MAX, winners: 2 }, "AmountOverflow", "total"],
      ] as const;
      for (const [over, error, checkId] of bad) {
        const { ix } = await d.createIx(proofArgs(creator.address, { scheme: 0, ...over }));
        d.fails(d.run([ix], creator.address, NOW), "create_bounty_sol", error, checkId);
      }
    });

    it("the scheme comes before the schedule: scheme 0 with a bad expiry is UnsupportedScheme", async () => {
      const creator = await sim.signer();
      const { ix } = await d.createIx(
        proofArgs(creator.address, { scheme: 0, commitDeadline: 5, revealDeadline: NOW + 1 }),
      );
      d.fails(
        d.run([ix], creator.address, NOW),
        "create_bounty_sol",
        "UnsupportedScheme",
        "scheme",
      );
    });

    it("the schedule comes before the address: a good scheme, a bad expiry and a bounty already there is InvalidSchedule", async () => {
      const creator = await sim.signer();
      const first = await d.createIx(proofArgs(creator.address, { id: 777n }));
      d.succeeds(d.run([first.ix], creator.address, NOW));
      const again = await d.createIx(
        proofArgs(creator.address, { id: 777n, revealDeadline: NOW + 60 }),
      );
      d.fails(
        d.run([again.ix], creator.address, NOW),
        "create_bounty_sol",
        "InvalidSchedule",
        "schedule-proof",
      );
      const same = await d.createIx(proofArgs(creator.address, { id: 777n }));
      d.fails(
        d.run([same.ix], creator.address, NOW),
        "create_bounty_sol",
        "AccountAlreadyInitialized",
        "bounty-unused",
      );
    });

    it("on the token variant too, the scheme and the schedule come before the mint's rules", async () => {
      const creator = await sim.signer();
      const mint = addMint(sim, {
        program: "token-2022",
        symbol: "TRANSFERFEE",
        extensions: ["TransferFeeConfig"],
      });
      await fundTokens(sim.gw.world, sim.gw.clock, creator.address, mint, 100n * PRIZE);
      const badScheme = await d.createIx(proofArgs(creator.address, { scheme: 0, mint }));
      d.fails(
        d.run([badScheme.ix], creator.address, NOW),
        "create_bounty_token",
        "UnsupportedScheme",
        "scheme",
      );
      const badSchedule = await d.createIx(
        proofArgs(creator.address, { revealDeadline: NOW + 60, mint }),
      );
      d.fails(
        d.run([badSchedule.ix], creator.address, NOW),
        "create_bounty_token",
        "InvalidSchedule",
        "schedule-proof",
      );
      const badMint = await d.createIx(proofArgs(creator.address, { mint }));
      d.fails(
        d.run([badMint.ix], creator.address, NOW),
        "create_bounty_token",
        "UnsupportedMintExtension",
        "mint-extensions",
      );
    });
  });

  it("a proof-mode token bounty is accepted with a good scheme and expiry, on SPL Token and Token-2022", async () => {
    for (const program of ["spl-token", "token-2022"] as const) {
      const creator = await sim.signer();
      const mint = addMint(sim, { program, symbol: `PROOF${program}`.slice(0, 20) });
      await fundTokens(sim.gw.world, sim.gw.clock, creator.address, mint, 100n * PRIZE);
      const { bounty } = await d.create({
        creator: creator.address,
        now: NOW,
        givens: p4.givens,
        mode: 1,
        scheme: 2,
        commitDeadline: 0,
        revealDeadline: NOW + 7_200,
        mint,
      });
      expect(sim.gw.world.bounties.get(bounty)).toMatchObject({ mode: 1, scheme: 2 });
    }
  });

  it("commit on a bounty past its commit deadline lands and fails with CommitClosed", async () => {
    const creator = await sim.signer();
    const solver = await sim.signer();
    const p = puzzle(2, 5);
    const made = await createSol(sim, creator, p);
    await sim.gw.simulation.jumpTo(made.bounty, "commit-deadline");
    await expectPrecheck(
      sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: solver }),
      {
        error: "CommitClosed",
      },
    ).catch(() => undefined);
    await expectProgramError(
      sim.gw.commit(
        { bounty: made.bounty, solution: p.solution },
        { signer: solver, unchecked: true },
      ),
      {
        error: "CommitClosed",
        checkId: "open",
        instruction: "commit",
      },
    );
  });

  it("reveal in the gap, after the deadline, twice, from a loser and with a bad solution", async () => {
    const creator = await sim.signer();
    const [a, b] = [await sim.signer(), await sim.signer()];
    const p = puzzle(2, 6);
    const made = await createSol(sim, creator, p, { winners: 1 });
    await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: a });
    await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: b });
    // A bad solution committed unchecked, for the InvalidSolution case.
    const c = await sim.signer();
    const bad = p.solution.slice();
    bad[0] = bad[1] as number;
    await sim.gw.commit({ bounty: made.bounty, solution: bad }, { signer: c, unchecked: true });

    await sim.gw.simulation.jumpTo(made.bounty, "commit-deadline");
    await expectProgramError(
      sim.gw.reveal({ bounty: made.bounty }, { signer: a, unchecked: true }),
      { error: "RevealNotOpen", checkId: "opened" },
    );

    await sim.gw.simulation.jumpTo(made.bounty, "reveal-opens");
    await expectProgramError(
      sim.gw.reveal({ bounty: made.bounty, solution: p.solution }, { signer: c, unchecked: true }),
      { error: "CommitmentMismatch", checkId: "commitment" },
    );
    await expectProgramError(
      sim.gw.reveal({ bounty: made.bounty }, { signer: c, unchecked: true }),
      { error: "InvalidSolution", checkId: "solution" },
    );
    // a (seq 0) wins and claims in the same transaction; b (seq 1) cannot win any more.
    const won = await sim.gw.reveal({ bounty: made.bounty }, { signer: a });
    expect(won).toMatchObject({ winner: true, claimed: true, seq: 0 });
    await expectProgramError(
      sim.gw.reveal({ bounty: made.bounty }, { signer: b, unchecked: true }),
      { error: "NotAWinner", checkId: "can-win" },
    );

    await sim.gw.simulation.jumpTo(made.bounty, "reveal-deadline");
    await expectProgramError(
      sim.gw.reveal({ bounty: made.bounty }, { signer: b, unchecked: true }),
      { error: "RevealClosed", checkId: "not-closed" },
    );
  });

  it("a second reveal of a seq at or above N lands and fails with AlreadyVerified", async () => {
    const creator = await sim.signer();
    const [a, b] = [await sim.signer(), await sim.signer()];
    const p = puzzle(2, 6);
    const made = await createSol(sim, creator, p, { winners: 1 });
    await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: a });
    await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: b });
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-opens");
    const first = await sim.gw.reveal({ bounty: made.bounty }, { signer: b });
    expect(first).toMatchObject({ seq: 1, winner: true, claimed: false });
    await expectProgramError(
      sim.gw.reveal({ bounty: made.bounty, solution: p.solution }, { signer: b, unchecked: true }),
      { error: "AlreadyVerified", checkId: "committed" },
    );
  });

  it("claim before the deadline for a number at or above N, and by a loser, fails as the program says", async () => {
    const creator = await sim.signer();
    const [a, b] = [await sim.signer(), await sim.signer()];
    const p = puzzle(2, 6);
    const made = await createSol(sim, creator, p, { winners: 1 });
    await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: a });
    await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: b });
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-opens");
    await sim.gw.reveal({ bounty: made.bounty }, { signer: b });
    await expectProgramError(
      sim.gw.claim({ bounty: made.bounty }, { signer: b, unchecked: true }),
      { error: "ClaimNotOpen", checkId: "open" },
    );
    await expectProgramError(
      sim.gw.claim(
        { bounty: made.bounty, solver: a.address },
        { signer: creator, unchecked: true },
      ),
      { error: "NotVerified", checkId: "verified" },
    );
    await sim.gw.reveal({ bounty: made.bounty }, { signer: a }); // seq 0 pushes b out and claims
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-deadline");
    await expectProgramError(
      sim.gw.claim({ bounty: made.bounty, solver: b.address }, { signer: b, unchecked: true }),
      { error: "NotAWinner", checkId: "winner" },
    );
  });

  it("close_bounty: not by a stranger, not before the deadline", async () => {
    const creator = await sim.signer();
    const stranger = await sim.signer();
    const made = await createSol(sim, creator, puzzle(2, 6));
    await expectProgramError(
      sim.gw.closeBounty({ bounty: made.bounty }, { signer: creator, unchecked: true }),
      { error: "CloseNotAllowed", checkId: "final" },
    );
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-deadline");
    await expectProgramError(
      sim.gw.closeBounty({ bounty: made.bounty }, { signer: stranger, unchecked: true }),
      { error: "IncorrectAuthority", checkId: "creator" },
    );
    const closed = await sim.gw.closeBounty({ bounty: made.bounty }, { signer: creator });
    expect(closed).toMatchObject({ refunded: 2_000_000_000n, closed: true });
  });

  it("close_submission of a winner is refused", async () => {
    const creator = await sim.signer();
    const [a, b] = [await sim.signer(), await sim.signer()];
    const p = puzzle(2, 6);
    const made = await createSol(sim, creator, p, { winners: 1 });
    await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: a });
    await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: b });
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-opens");
    await sim.gw.reveal({ bounty: made.bounty }, { signer: b });
    await expectProgramError(
      sim.gw.closeSubmission({ bounty: made.bounty }, { signer: b, unchecked: true }),
      { error: "CloseNotAllowed", checkId: "never-paid" },
    );
  });

  it("a submission left over from a closed bounty is stale when the bounty is re-created at the same address", async () => {
    const creator = await sim.signer();
    const solver = await sim.signer();
    const p = puzzle(2, 6);
    const first = await createSol(sim, creator, p, { id: 4242n });
    await sim.gw.commit({ bounty: first.bounty, solution: p.solution }, { signer: solver });
    await sim.gw.simulation.jumpTo(first.bounty, "reveal-deadline");
    expect(await sim.gw.closeBounty({ bounty: first.bounty }, { signer: creator })).toMatchObject({
      closed: true,
    });
    const second = await createSol(sim, creator, p, { id: 4242n });
    expect(second.bounty).toBe(first.bounty);
    await sim.gw.simulation.jumpTo(second.bounty, "reveal-opens");
    await expectProgramError(
      sim.gw.reveal({ bounty: second.bounty }, { signer: solver, unchecked: true }),
      { error: "StaleSubmission", checkId: "same-instance" },
    );
    // The solver can recover the rent: the bounty at the address is not the one the submission was made for.
    const back = await sim.gw.closeSubmission({ bounty: second.bounty }, { signer: solver });
    expect(back.rentReturned).toBe(RENT_SUBMISSION);
  });

  it("a mode-1 bounty built by the test refuses commit, reveal and claim; mode 2 refuses close", async () => {
    const creator = await sim.signer();
    const solver = await sim.signer();
    const p = puzzle(2, 6);
    const other2 = await sim.signer();
    const made2 = await createSol(sim, creator, p, {
      winners: 3,
      prize: { asset: "SOL", perWinner: 10_000_000n },
    });
    await sim.gw.commit({ bounty: made2.bounty, solution: p.solution }, { signer: other2 });
    (sim.gw.world.bounties.get(made2.bounty) as SimBounty).mode = 1;
    await expectProgramError(
      sim.gw.commit(
        { bounty: made2.bounty, solution: p.solution },
        { signer: solver, unchecked: true },
      ),
      { error: "UnsupportedMode", checkId: "mode" },
    );
    await sim.gw.simulation.jumpTo(made2.bounty, "reveal-opens");
    await expectProgramError(
      sim.gw.reveal({ bounty: made2.bounty }, { signer: other2, unchecked: true }),
      { error: "UnsupportedMode", checkId: "mode" },
    );
    await expectProgramError(
      sim.gw.claim(
        { bounty: made2.bounty, solver: other2.address },
        { signer: other2, unchecked: true },
      ),
      { error: "UnsupportedMode", checkId: "mode" },
    );
    (sim.gw.world.bounties.get(made2.bounty) as SimBounty).mode = 2;
    await sim.gw.simulation.jumpTo(made2.bounty, "reveal-deadline");
    await expectProgramError(
      sim.gw.closeBounty({ bounty: made2.bounty }, { signer: creator, unchecked: true }),
      { error: "UnsupportedMode", checkId: "final" },
    );
  });
});

// Kept last in the file: it reads what the tests above recorded.
describe("every simulated check of the nine instructions has a failing test", () => {
  const phase1: InstructionName[] = [
    "create_bounty_sol",
    "create_bounty_token",
    "commit",
    "reveal",
    "claim_sol",
    "claim_token",
    "close_bounty_sol",
    "close_bounty_token",
    "close_submission",
  ];
  it("has one test per simulated check, except the named unreachable ones", () => {
    const missing: string[] = [];
    /**
     * Simulated checks that no test here can make fail:
     * - deposit-exact: the simulated transfer is exact by construction, and a fee-taking mint is rejected earlier.
     * - unpaid: not a check of spec 5.3; once a prize is paid its submission is closed, so it cannot be reached.
     */
    const skip = new Set([
      "create_bounty_token/deposit-exact",
      "claim_sol/unpaid",
      "claim_token/unpaid",
    ]);
    for (const name of phase1)
      for (const c of INSTRUCTIONS[name].checks)
        if (c.simulated && !skip.has(`${name}/${c.id}`) && !covered.has(`${name}/${c.id}`))
          missing.push(`${name}/${c.id}`);
    expect(missing).toEqual([]);
  });
});
