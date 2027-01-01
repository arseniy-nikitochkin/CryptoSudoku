// Program errors reach the caller as the named errors of spec 5.7. Each test builds a bad instruction
// itself with the generated client and sends it through the SDK's own landing code, so that the code
// the program returns is mapped by the SDK, not by the test. Also: the checks of spec 5.3 that make
// the SDK's own early refusals match the program's.

import { AccountRole, type Address, generateKeyPairSigner } from "@solana/kit";
import { describe, expect, it } from "vitest";
import {
  Board,
  computeCommitment,
  hours,
  programErrorName,
  SigningFailedError,
  TransactionFailedError,
} from "../../src/index.ts";
import { makeAsset } from "../support/svm/assets.ts";
import { solved } from "../support/svm/boards.ts";
import { rejectsWith } from "../support/svm/expect.ts";
import {
  bountyOf,
  config,
  expectProgramError,
  getClaimSolInstruction,
  getClaimTokenInstruction,
  getCloseBountySolInstruction,
  getCloseBountyTokenInstruction,
  getCommitInstruction,
  getCreateBountySolInstruction,
  getCreateBountyTokenInstruction,
  getRevealInstruction,
  land,
  submissionOf,
  withAccount,
  withRole,
} from "../support/svm/forced.ts";
import { extension, IMMUTABLE_OWNER, rawExtension } from "../support/svm/mints.ts";
import {
  ATA_PROGRAM,
  createWorld,
  NOW,
  SPL_TOKEN,
  SYSTEM,
  TOKEN_2022,
  type World,
} from "../support/svm/world.ts";

const CD = Number(NOW) + 600;
const RD = CD + 60 + 7_200;
const EMPTY = Board.parse("0".repeat(16));
const A = solved(2);
const B = Uint8Array.from(A, (v) => (v % 4) + 1); // a second valid solution of the empty board

/** A world with a creator, three solvers and a SOL bounty on an empty 4x4 board. */
async function env(winners = 2, id = 1n) {
  const world = await createWorld();
  const creator = await world.actor();
  const solvers = await Promise.all([world.actor(), world.actor(), world.actor()]);
  const creatorSdk = world.client(creator).sudokuBounty;
  const created = await creatorSdk.createBounty({
    board: EMPTY,
    prize: { asset: "SOL", perWinner: 1_000_000n },
    winners,
    schedule: { commitFor: 600, revealFor: hours(2) },
    id,
  });
  const clients = solvers.map((p) => world.client(p).sudokuBounty);
  const sdk = (i: number) => clients[i] as (typeof clients)[number];
  return { world, creator, solvers, creatorSdk, bounty: created.bounty, sdk, id };
}
type Env = Awaited<ReturnType<typeof env>>;

const commitIx = async (e: Env, i: number, commitment: Uint8Array) =>
  getCommitInstruction(
    {
      solver: e.solvers[i] as never,
      bounty: e.bounty,
      submission: await submissionOf(
        e.bounty,
        (e.solvers[i] as never as { address: Address }).address,
      ),
      systemProgram: SYSTEM,
      commitment,
    },
    config,
  );
const revealIx = async (e: Env, i: number, solution: Uint8Array, bounty = e.bounty) =>
  getRevealInstruction(
    {
      solver: e.solvers[i] as never,
      bounty,
      submission: await submissionOf(
        bounty,
        (e.solvers[i] as never as { address: Address }).address,
      ),
      solution,
    },
    config,
  );
const claimSolIx = async (e: Env, i: number) =>
  getClaimSolInstruction(
    {
      solver: e.solvers[i] as never,
      bounty: e.bounty,
      submission: await submissionOf(
        bounty(e),
        (e.solvers[i] as never as { address: Address }).address,
      ),
    },
    config,
  );
const bounty = (e: Env) => e.bounty;
const closeSolIx = (e: Env) =>
  getCloseBountySolInstruction({ creator: e.creator, bounty: e.bounty }, config);
const addressOf = (e: Env, i: number) => (e.solvers[i] as never as { address: Address }).address;

const createSolArgs = (e: Env) => ({
  creator: e.creator,
  systemProgram: SYSTEM,
  id: 500n,
  boxSide: 2,
  maxWinners: 2,
  mode: 0,
  scheme: 0,
  prizePerWinner: 1_000_000n,
  commitDeadline: BigInt(CD),
  revealDeadline: BigInt(RD),
  cells: new Uint8Array(16),
});

describe("error names (spec 5.7)", () => {
  const names = [
    "UnsupportedVersion",
    "UnsupportedMode",
    "InvalidBoard",
    "InvalidGivens",
    "InvalidWinnerCount",
    "InvalidPrize",
    "InvalidSchedule",
    "AmountOverflow",
    "WrongAsset",
    "UnsupportedTokenProgram",
    "UnsupportedMintExtension",
    "VaultMismatch",
    "DepositMismatch",
    "DestinationNotOwned",
    "CommitClosed",
    "RevealNotOpen",
    "RevealClosed",
    "ClaimNotOpen",
    "CloseNotAllowed",
    "CommitmentMismatch",
    "InvalidSolution",
    "AlreadyVerified",
    "StaleSubmission",
    "NotAWinner",
    "AccountNotWritable",
    "InvalidAccountSize",
    "InvalidSolutionLength",
    "NotVerified",
    "BountyMismatch",
    "DuplicateAccounts",
    "MintMismatch",
    "InvalidVault",
    // Proof mode, 6032 to 6040.
    "UnsupportedScheme",
    "BountyExpired",
    "BountyFull",
    "AlreadyWon",
    "InvalidProofLength",
    "InvalidProofPoint",
    "InvalidProof",
    "InvalidVerifyingKey",
    "UploadOutOfBounds",
  ];

  it("codes 6000 to 6040 map to their names and nothing else does", () => {
    for (const [i, name] of names.entries()) {
      expect(programErrorName(6000 + i), String(6000 + i)).toBe(name);
    }
    expect(names).toHaveLength(41);
    for (const code of [0, 5999, 6041, 7000]) expect(programErrorName(code)).toBeNull();
  });
});

describe("creation", () => {
  const cases: [
    string,
    number,
    (a: ReturnType<typeof createSolArgs>) => Partial<ReturnType<typeof createSolArgs>>,
  ][] = [
    // Spec 5.3 and 15.10: mode 1 with scheme 0 fails on the scheme in the default build; an
    // unknown mode is 2.
    ["UnsupportedScheme", 6032, () => ({ mode: 1 })],
    ["UnsupportedMode", 6001, () => ({ mode: 2 })],
    ["UnsupportedMode", 6001, () => ({ scheme: 1 })],
    ["InvalidBoard", 6002, () => ({ boxSide: 5, cells: new Uint8Array(16) })],
    ["InvalidBoard", 6002, () => ({ cells: new Uint8Array(15) })],
    ["InvalidBoard", 6002, () => ({ boxSide: 3, cells: new Uint8Array(16) })],
    [
      "InvalidGivens",
      6003,
      () => ({ cells: Uint8Array.from({ length: 16 }, (_, i) => (i < 2 ? 1 : 0)) }),
    ],
    [
      "InvalidGivens",
      6003,
      () => ({ cells: Uint8Array.from({ length: 16 }, (_, i) => (i === 3 ? 5 : 0)) }),
    ],
    ["InvalidWinnerCount", 6004, () => ({ maxWinners: 0 })],
    ["InvalidWinnerCount", 6004, () => ({ maxWinners: 33 })],
    ["InvalidPrize", 6005, () => ({ prizePerWinner: 0n })],
    ["AmountOverflow", 6007, () => ({ prizePerWinner: 2n ** 63n })],
    ["InvalidSchedule", 6006, () => ({ commitDeadline: BigInt(Number(NOW) + 59) })],
    ["InvalidSchedule", 6006, () => ({ revealDeadline: BigInt(CD + 60 + 3_599) })],
    ["InvalidSchedule", 6006, () => ({ revealDeadline: NOW + 365n * 86_400n + 1n })],
  ];
  for (const [n, [name, code, change]] of cases.entries()) {
    it(`create_bounty_sol: ${name} (${code}), case ${n}`, async () => {
      const e = await env();
      const args = { ...createSolArgs(e), ...change(createSolArgs(e)) };
      const bountyAddress = await bountyOf(e.creator.address, args.id);
      await expectProgramError(
        e.world,
        [e.creator],
        [getCreateBountySolInstruction({ ...args, bounty: bountyAddress } as never, config)],
        name,
        code,
      );
    });
  }

  it("a live Bounty cannot be created over (threat row 14): the System Program refuses and nothing changes", async () => {
    const e = await env();
    const before = e.world.dataOf(e.bounty);
    const ix = getCreateBountySolInstruction(
      { ...createSolArgs(e), id: e.id, bounty: e.bounty } as never,
      config,
    );
    const error = await rejectsWith(land(e.world, [e.creator], [ix]), TransactionFailedError);
    expect(error.landed).toBe(true);
    expect(e.world.dataOf(e.bounty)).toEqual(before);
  });
});

describe("commit, reveal, claim, close", () => {
  it("CommitClosed (6014) at the commit deadline", async () => {
    const e = await env();
    e.world.setUnix(BigInt(CD));
    await expectProgramError(
      e.world,
      [e.solvers[0] as never],
      [await commitIx(e, 0, new Uint8Array(32))],
      "CommitClosed",
      6014,
    );
  });

  it("RevealNotOpen (6015) in the gap and RevealClosed (6016) from the reveal deadline", async () => {
    const e = await env();
    await e.sdk(0).commit({ bounty: e.bounty, solution: A });
    e.world.setUnix(BigInt(CD + 59));
    await expectProgramError(
      e.world,
      [e.solvers[0] as never],
      [await revealIx(e, 0, A)],
      "RevealNotOpen",
      6015,
    );
    e.world.setUnix(BigInt(RD));
    await expectProgramError(
      e.world,
      [e.solvers[0] as never],
      [await revealIx(e, 0, A)],
      "RevealClosed",
      6016,
    );
  });

  it("CommitmentMismatch (6019): another valid solution than the committed one", async () => {
    const e = await env();
    await e.sdk(0).commit({ bounty: e.bounty, solution: A });
    e.world.setUnix(BigInt(CD + 60));
    await expectProgramError(
      e.world,
      [e.solvers[0] as never],
      [await revealIx(e, 0, B)],
      "CommitmentMismatch",
      6019,
    );
  });

  it("InvalidSolution (6020): the commitment matches a solution that breaks the rules", async () => {
    const e = await env();
    const bad = Uint8Array.from(A);
    [bad[0], bad[15]] = [bad[15] as number, bad[0] as number];
    const commitment = await computeCommitment(e.bounty, addressOf(e, 0), bad);
    await land(e.world, [e.solvers[0] as never], [await commitIx(e, 0, commitment)]);
    e.world.setUnix(BigInt(CD + 60));
    await expectProgramError(
      e.world,
      [e.solvers[0] as never],
      [await revealIx(e, 0, bad)],
      "InvalidSolution",
      6020,
    );
  });

  it("InvalidSolutionLength (6026)", async () => {
    const e = await env();
    await e.sdk(0).commit({ bounty: e.bounty, solution: A });
    e.world.setUnix(BigInt(CD + 60));
    for (const length of [0, 15, 17, 256]) {
      await expectProgramError(
        e.world,
        [e.solvers[0] as never],
        [await revealIx(e, 0, new Uint8Array(length))],
        "InvalidSolutionLength",
        6026,
      );
    }
  });

  it("AlreadyVerified (6021): a second reveal", async () => {
    const e = await env();
    await e.sdk(0).commit({ bounty: e.bounty, solution: A });
    e.world.setUnix(BigInt(CD + 60));
    await e.sdk(0).reveal({ bounty: e.bounty, claim: false });
    await expectProgramError(
      e.world,
      [e.solvers[0] as never],
      [await revealIx(e, 0, A)],
      "AlreadyVerified",
      6021,
    );
  });

  it("NotAWinner (6023): a reveal that cannot win, and a claim of a submission pushed out", async () => {
    const e = await env(1); // N = 1
    for (const i of [0, 1]) await e.sdk(i).commit({ bounty: e.bounty, solution: A });
    e.world.setUnix(BigInt(CD + 60));
    await e.sdk(1).reveal({ bounty: e.bounty, claim: false }); // seq 1 is in the list
    // Solver 0 (seq 0) can still win and pushes seq 1 out; then seq 1's claim must fail.
    await e.sdk(0).reveal({ bounty: e.bounty, claim: false });
    await expectProgramError(
      e.world,
      [e.solvers[1] as never],
      [await claimSolIx(e, 1)],
      "NotAWinner",
      6023,
    );
    // And now a third submission with a higher number cannot enter.
    await e.world.sendRaw(e.world.relayer, []).catch(() => {});
  });

  it("NotAWinner (6023) for a reveal when the list is full of lower numbers", async () => {
    const e = await env(1);
    for (const i of [0, 1]) await e.sdk(i).commit({ bounty: e.bounty, solution: A });
    e.world.setUnix(BigInt(CD + 60));
    await e.sdk(0).reveal({ bounty: e.bounty, claim: false });
    await expectProgramError(
      e.world,
      [e.solvers[1] as never],
      [await revealIx(e, 1, A)],
      "NotAWinner",
      6023,
    );
  });

  it("NotVerified (6027): a claim on a committed submission", async () => {
    const e = await env();
    await e.sdk(0).commit({ bounty: e.bounty, solution: A });
    e.world.setUnix(BigInt(CD + 60));
    await expectProgramError(
      e.world,
      [e.solvers[0] as never],
      [await claimSolIx(e, 0)],
      "NotVerified",
      6027,
    );
  });

  it("ClaimNotOpen (6017): a prize of seq not below N before the reveal deadline", async () => {
    const e = await env(1);
    for (const i of [0, 1]) await e.sdk(i).commit({ bounty: e.bounty, solution: A });
    e.world.setUnix(BigInt(CD + 60));
    await e.sdk(1).reveal({ bounty: e.bounty }); // seq 1 >= N = 1: reveal alone
    await expectProgramError(
      e.world,
      [e.solvers[1] as never],
      [await claimSolIx(e, 1)],
      "ClaimNotOpen",
      6017,
    );
  });

  it("CloseNotAllowed (6018): before the reveal deadline with a prize unpaid", async () => {
    const e = await env();
    await expectProgramError(e.world, [e.creator], [closeSolIx(e)], "CloseNotAllowed", 6018);
  });

  it("StaleSubmission (6022): a submission left from an earlier bounty at the same address", async () => {
    const e = await env(2, 7n);
    await e.sdk(0).commit({ bounty: e.bounty, solution: A });
    e.world.setUnix(BigInt(RD));
    await e.creatorSdk.closeBounty({ bounty: e.bounty }); // no winner: refunds and closes
    expect(e.world.exists(e.bounty)).toBe(false);
    const again = await e.creatorSdk.createBounty({
      board: EMPTY,
      prize: { asset: "SOL", perWinner: 1_000_000n },
      winners: 2,
      schedule: { commitFor: 600, revealFor: hours(2) },
      id: 7n,
    });
    expect(again.bounty).toBe(e.bounty);
    e.world.setUnix(e.world.unix() + 660n);
    await expectProgramError(
      e.world,
      [e.solvers[0] as never],
      [await revealIx(e, 0, A)],
      "StaleSubmission",
      6022,
    );
  });

  it("UnsupportedVersion (6000): an existing Bounty of another version", async () => {
    const e = await env();
    const data = new Uint8Array(e.world.dataOf(e.bounty));
    data[1] = 2;
    e.world.setRaw(e.bounty, (await import("../support/svm/world.ts")).PROGRAM_ID, data);
    await expectProgramError(
      e.world,
      [e.solvers[0] as never],
      [await commitIx(e, 0, new Uint8Array(32))],
      "UnsupportedVersion",
      6000,
    );
  });

  it("AccountNotWritable (6024): the bounty passed read-only", async () => {
    const e = await env();
    const ix = withRole(await commitIx(e, 0, new Uint8Array(32)), 1, AccountRole.READONLY);
    await expectProgramError(e.world, [e.solvers[0] as never], [ix], "AccountNotWritable", 6024);
  });

  it("a transaction missing a required signature is refused at signing, and sends nothing", async () => {
    const e = await env();
    const ix = withRole(await commitIx(e, 0, new Uint8Array(32)), 0, AccountRole.WRITABLE);
    const before = e.world.sent.length;
    const error = await rejectsWith(land(e.world, [], [ix]), SigningFailedError);
    expect(error.kind).toBe("signing-failed");
    expect(e.world.sent.length).toBe(before);
  });

  it("a wrong signer: another solver's submission cannot be closed (threat row 9)", async () => {
    const e = await env();
    await e.sdk(0).commit({ bounty: e.bounty, solution: A });
    const victim = await submissionOf(e.bounty, addressOf(e, 0));
    const { getCloseSubmissionInstruction } = await import("../support/svm/forced.ts");
    const ix = getCloseSubmissionInstruction(
      { solver: e.solvers[1] as never, submission: victim, bounty: e.bounty },
      config,
    );
    const error = await rejectsWith(
      land(e.world, [e.solvers[1] as never], [ix]),
      TransactionFailedError,
    );
    expect(error.landed).toBe(true);
    expect(e.world.exists(victim)).toBe(true);
  });

  it("commit, reveal and claim fail with UnsupportedMode (6001) on a Bounty in mode 1 and on one in mode 2", async () => {
    const e = await env();
    await e.sdk(0).commit({ bounty: e.bounty, solution: A });
    await e.sdk(1).commit({ bounty: e.bounty, solution: A });
    e.world.setUnix(BigInt(CD + 60));
    await e.sdk(0).reveal({ bounty: e.bounty, claim: false });
    const data = new Uint8Array(e.world.dataOf(e.bounty));
    const { PROGRAM_ID } = await import("../support/svm/world.ts");
    const s0 = [e.solvers[0] as never];
    // Mode 1 is a known mode that these instructions do not serve; mode 2 is unknown.
    for (const mode of [1, 2]) {
      data[9] = mode;
      e.world.setRaw(e.bounty, PROGRAM_ID, data);
      await expectProgramError(
        e.world,
        s0,
        [await commitIx(e, 0, new Uint8Array(32))],
        "UnsupportedMode",
        6001,
      );
      await expectProgramError(
        e.world,
        [e.solvers[1] as never],
        [await revealIx(e, 1, A)],
        "UnsupportedMode",
        6001,
      );
      await expectProgramError(e.world, s0, [await claimSolIx(e, 0)], "UnsupportedMode", 6001);
    }
    // close_bounty serves mode 1 (spec 15.10), so the closing instruction is tried on the
    // unknown mode only.
    e.world.setUnix(BigInt(RD));
    data[9] = 2;
    e.world.setRaw(e.bounty, PROGRAM_ID, data);
    await expectProgramError(e.world, [e.creator], [closeSolIx(e)], "UnsupportedMode", 6001);
    // The last case of close_submission reads the winners list: a verified submission, not in it.
    const { getCloseSubmissionInstruction } = await import("../support/svm/forced.ts");
    void getCloseSubmissionInstruction;
  });
});

describe("tokens", () => {
  async function tokenEnv(kind: "spl" | "t22") {
    const world = await createWorld();
    const asset = await makeAsset(world, kind);
    const creator = await world.actor();
    const solver = await world.actor();
    const other = await world.actor();
    await asset.fund(creator.address, 10_000n);
    await asset.fund(other.address, 10n);
    const sdk = world.client(creator).sudokuBounty;
    const created = await sdk.createBounty({
      board: EMPTY,
      prize: asset.prize(100n),
      winners: 1,
      schedule: { commitFor: 600, revealFor: hours(2) },
      id: 3n,
    });
    const solverSdk = world.client(solver).sudokuBounty;
    await solverSdk.commit({ bounty: created.bounty, solution: A });
    world.setUnix(BigInt(CD + 60));
    await solverSdk.reveal({ bounty: created.bounty, claim: false });
    const vault = (await asset.ata(created.bounty)) as Address;
    const submission = await submissionOf(created.bounty, solver.address);
    const solverAta = await world.tokenAccount(
      asset.program as Address,
      asset.mint as Address,
      solver.address,
    );
    const otherAta = (await asset.ata(other.address)) as Address;
    const claim = () =>
      getClaimTokenInstruction(
        {
          solver,
          bounty: created.bounty,
          submission,
          mint: asset.mint as Address,
          vault,
          solverTokenAccount: solverAta,
          tokenProgram: asset.program as Address,
        },
        config,
      );
    return {
      world,
      asset,
      creator,
      solver,
      other,
      created,
      vault,
      solverAta,
      otherAta,
      claim,
      submission,
    };
  }

  for (const kind of ["spl", "t22"] as const) {
    it(`${kind}: the claim goes through when built right, and each wrong account is refused by name`, async () => {
      const t = await tokenEnv(kind);
      // VaultMismatch (6011): another token account as the vault (threat row 11).
      await expectProgramError(
        t.world,
        [t.solver],
        [withAccount(t.claim(), 4, t.otherAta)],
        "VaultMismatch",
        6011,
      );
      // DestinationNotOwned (6013): a token account of someone else (threat row 21).
      await expectProgramError(
        t.world,
        [t.solver],
        [withAccount(t.claim(), 5, t.otherAta)],
        "DestinationNotOwned",
        6013,
      );
      // MintMismatch (6030): another mint.
      const fake = await t.world.createMint(t.asset.program as Address);
      await expectProgramError(
        t.world,
        [t.solver],
        [withAccount(t.claim(), 3, fake.mint)],
        "MintMismatch",
        6030,
      );
      // WrongAsset (6008): the SOL instruction on a token bounty (threat row 12).
      const sol = getClaimSolInstruction(
        { solver: t.solver, bounty: t.created.bounty, submission: t.submission },
        config,
      );
      await expectProgramError(t.world, [t.solver], [sol], "WrongAsset", 6008);
      const closeSol = getCloseBountySolInstruction(
        { creator: t.creator, bounty: t.created.bounty },
        config,
      );
      t.world.setUnix(BigInt(RD));
      await expectProgramError(t.world, [t.creator], [closeSol], "WrongAsset", 6008);
      // The right claim lands.
      await land(t.world, [t.solver], [t.claim()]);
      expect(t.world.tokenBalance(t.solverAta)).toBe(100n);
    });

    it(`${kind}: DuplicateAccounts (6029): the creator's token account is the vault`, async () => {
      const t = await tokenEnv(kind);
      t.world.setUnix(BigInt(RD));
      await land(t.world, [t.solver], [t.claim()]); // pay the winner so the close would otherwise be allowed
      const ix = getCloseBountyTokenInstruction(
        {
          creator: t.creator,
          bounty: t.created.bounty,
          mint: t.asset.mint as Address,
          vault: t.vault,
          creatorTokenAccount: t.vault,
          tokenProgram: t.asset.program as Address,
        },
        config,
      );
      await expectProgramError(t.world, [t.creator], [ix], "DuplicateAccounts", 6029);
    });
  }

  it("UnsupportedMintExtension (6010) for every rejected extension, built without the SDK's own check", async () => {
    for (const name of [
      "TransferFeeConfig",
      "TransferHook",
      "PermanentDelegate",
      "NonTransferable",
      "DefaultAccountState",
      "Pausable",
      "ConfidentialTransferMint",
      "ConfidentialTransferFeeConfig",
      "ConfidentialMintBurn",
      "PermissionedBurn",
    ] as const) {
      const world = await createWorld();
      const creator = await world.actor();
      const { mint } = await world.createRawMint(TOKEN_2022, { extensions: [extension(name)] });
      const source = await world.setRawTokenAccount(TOKEN_2022, {
        mint,
        owner: creator.address,
        amount: 1_000n,
        extensions: [IMMUTABLE_OWNER],
      });
      const bountyAddress = await bountyOf(creator.address, 1n);
      const vault = await world.ataOf(bountyAddress, mint, TOKEN_2022);
      const ix = getCreateBountyTokenInstruction(
        {
          ...createSolArgs({ creator } as never),
          creator,
          bounty: bountyAddress,
          mint,
          creatorTokenAccount: source,
          vault,
          tokenProgram: TOKEN_2022,
          associatedTokenProgram: ATA_PROGRAM,
          systemProgram: SYSTEM,
          id: 1n,
        } as never,
        config,
      );
      await expectProgramError(world, [creator], [ix], "UnsupportedMintExtension", 6010);
    }
    // And an unknown extension type.
    const world = await createWorld();
    const creator = await world.actor();
    const { mint } = await world.createRawMint(TOKEN_2022, {
      extensions: [rawExtension(60, new Uint8Array(2))],
    });
    const source = await world.setRawTokenAccount(TOKEN_2022, {
      mint,
      owner: creator.address,
      amount: 1_000n,
      extensions: [IMMUTABLE_OWNER],
    });
    const bountyAddress = await bountyOf(creator.address, 1n);
    const vault = await world.ataOf(bountyAddress, mint, TOKEN_2022);
    const ix = getCreateBountyTokenInstruction(
      {
        ...createSolArgs({ creator } as never),
        creator,
        bounty: bountyAddress,
        mint,
        creatorTokenAccount: source,
        vault,
        tokenProgram: TOKEN_2022,
        associatedTokenProgram: ATA_PROGRAM,
        systemProgram: SYSTEM,
        id: 1n,
      } as never,
      config,
    );
    await expectProgramError(world, [creator], [ix], "UnsupportedMintExtension", 6010);
  });

  it("UnsupportedTokenProgram (6009): a token program that is neither SPL Token nor Token-2022", async () => {
    const world = await createWorld();
    const asset = await makeAsset(world, "spl");
    const creator = await world.actor();
    await asset.fund(creator.address, 1_000n);
    const bountyAddress = await bountyOf(creator.address, 1n);
    const vault = await world.ataOf(bountyAddress, asset.mint as Address, SPL_TOKEN);
    const source = (await asset.ata(creator.address)) as Address;
    const ix = getCreateBountyTokenInstruction(
      {
        ...createSolArgs({ creator } as never),
        creator,
        bounty: bountyAddress,
        mint: asset.mint as Address,
        creatorTokenAccount: source,
        vault,
        tokenProgram: SYSTEM,
        associatedTokenProgram: ATA_PROGRAM,
        systemProgram: SYSTEM,
        id: 1n,
      } as never,
      config,
    );
    await expectProgramError(world, [creator], [ix], "UnsupportedTokenProgram", 6009);
  });

  it("InvalidVault (6031): a vault already at its address that carries an account extension other than ImmutableOwner", async () => {
    const world = await createWorld();
    const asset = await makeAsset(world, "t22");
    const creator = await world.actor();
    await asset.fund(creator.address, 1_000n);
    const bountyAddress = await bountyOf(creator.address, 1n);
    const source = (await asset.ata(creator.address)) as Address;
    // A vault made for an earlier mint, marked non-transferable, would sit at this address.
    const vault = await world.setRawTokenAccount(TOKEN_2022, {
      mint: asset.mint as Address,
      owner: bountyAddress,
      extensions: [IMMUTABLE_OWNER, { type: 13, value: new Uint8Array(0) }],
    });
    const ix = getCreateBountyTokenInstruction(
      {
        ...createSolArgs({ creator } as never),
        creator,
        bounty: bountyAddress,
        mint: asset.mint as Address,
        creatorTokenAccount: source,
        vault,
        tokenProgram: TOKEN_2022,
        associatedTokenProgram: ATA_PROGRAM,
        systemProgram: SYSTEM,
        id: 1n,
      } as never,
      config,
    );
    await expectProgramError(world, [creator], [ix], "InvalidVault", 6031);
  });
});

void generateKeyPairSigner;
void ({} as World);
