/**
 * The simulated world on first use (spec 8): simulated creators and solvers,
 * three test mints (an SPL Token with a freeze authority, a Token-2022 mint
 * with metadata and a close authority, and a Token-2022 mint with a transfer
 * fee that the program rejects), and a handful of bounties in different
 * phases, sizes, assets and modes.
 *
 * Seeding replays history: the clock is set two and a half hours back and
 * every bounty, commit, reveal, claim and proof goes through the same
 * simulated instructions as the user's own actions, without events.
 */

import { type Address, generateKeyPairSigner } from "@solana/kit";
import type { BoxSide } from "../../sudoku/board.ts";
import { type Difficulty, generatePuzzle } from "../../sudoku/generator.ts";
import {
  findAssociatedTokenAddress,
  findBountyAddress,
  findSubmissionAddress,
  findWinnerRecordAddress,
} from "../addresses.ts";
import { LAMPORTS_PER_SOL } from "../amounts.ts";
import { computeCommitment, toHex } from "../commitment.ts";
import { REVEAL_GAP, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "../program.ts";
import { schemeById, schemeByKey } from "../schemes.ts";
import { type SimClock, SLOT_MS } from "./clock.ts";
import { prepareInstructions, type SimIx } from "./execution.ts";
import {
  airdropIx,
  claimIx,
  commitIx,
  createBountyIx,
  createIdempotentIx,
  mintToIx,
  revealIx,
  submitProofIx,
  type TokenIxAccounts,
} from "./instructions.ts";
import { randomBytes, stubProofTag } from "./stub-prover.ts";
import { type AppliedTransaction, runImmediately } from "./transactions.ts";
import { addressFromBytes, type SimIdentity, type SimMint, type WorldState } from "./world.ts";

/** Names of the simulated actors. */
export const SIMULATED_CREATORS = ["Kite", "Moss", "Ember"] as const;
export const SIMULATED_SOLVERS = ["Reed", "Wren", "Fern", "Quill", "Sable"] as const;

/** A new address with a key made in the browser when WebCrypto supports Ed25519, else random bytes. Only the address is kept. */
export async function newKeyAddress(): Promise<Address> {
  try {
    return (await generateKeyPairSigner()).address;
  } catch {
    return addressFromBytes(randomBytes(32));
  }
}

/** A random u64 bounty id (5.1). */
export function randomBountyId(): bigint {
  const bytes = randomBytes(8);
  let id = 0n;
  for (const b of bytes) id = (id << 8n) | BigInt(b);
  return id;
}

/** The faucet, the mint authority, and the test mints, found by role. */
export interface SeedHandles {
  readonly faucet: Address;
  readonly issuer: Address;
}

/** Finds the faucet and issuer of a seeded world. */
export function seedHandles(world: WorldState): SeedHandles {
  const faucet = world.identities.find((i) => i.kind === "issuer" && i.label === "Faucet");
  const issuer = world.identities.find(
    (i) => i.kind === "issuer" && i.label === "Test token issuer",
  );
  if (!faucet || !issuer) throw new Error("simulation bug: world has no faucet or issuer");
  return { faucet: faucet.address, issuer: issuer.address };
}

/** Test tokens every new demo key and adopted wallet receives, in whole tokens. */
export const STARTER_TOKENS: Readonly<Record<string, bigint>> = {
  tUSD: 1_000n,
  ZEN: 1_000n,
  FEE: 100n,
};
/** SOL every new demo key and adopted wallet receives. */
export const STARTER_LAMPORTS = 5n * LAMPORTS_PER_SOL;

function tokenProgramOf(mint: SimMint): Address {
  return mint.program === "token-2022" ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID;
}

/** Mints `amount` base units of `mint` to `owner`, creating the token account. Immediate, no events. */
export async function fundTokens(
  world: WorldState,
  clock: SimClock,
  owner: Address,
  mint: SimMint,
  amount: bigint,
  onApplied?: (transaction: AppliedTransaction) => void,
): Promise<void> {
  const account = await findAssociatedTokenAddress(owner, tokenProgramOf(mint), mint.address);
  fundTokensTo(world, clock, owner, mint, account, amount, onApplied);
}

/** As `fundTokens`, with the owner's associated token account already derived: synchronous. */
export function fundTokensTo(
  world: WorldState,
  clock: SimClock,
  owner: Address,
  mint: SimMint,
  account: Address,
  amount: bigint,
  onApplied?: (transaction: AppliedTransaction) => void,
): void {
  const { issuer } = seedHandles(world);
  const program = tokenProgramOf(mint);
  runImmediately(
    world,
    clock,
    issuer,
    [
      createIdempotentIx({
        payer: issuer,
        account,
        owner,
        mint: mint.address,
        tokenProgram: program,
      }),
      mintToIx({ authority: issuer, mint: mint.address, account, amount }),
    ],
    onApplied,
  );
}

export function fundLamports(
  world: WorldState,
  clock: SimClock,
  owner: Address,
  lamports: bigint,
  onApplied?: (transaction: AppliedTransaction) => void,
): void {
  const { faucet } = seedHandles(world);
  runImmediately(world, clock, faucet, [airdropIx({ faucet, to: owner, lamports })], onApplied);
}

interface Timeline {
  at(secondsFromStart: number): void;
  readonly start: number;
  readonly end: number;
}

function timeline(
  clock: SimClock,
  startMs: number,
  baseSlot: number,
  endSeconds: number,
): Timeline {
  return {
    start: Math.floor(startMs / 1000),
    end: Math.floor(startMs / 1000) + endSeconds,
    at(seconds) {
      clock.setTime(baseSlot + Math.round((seconds * 1000) / SLOT_MS), startMs + seconds * 1000);
    },
  };
}

interface SeedBountySpec {
  readonly creator: Address;
  readonly boxSide: BoxSide;
  readonly difficulty: Difficulty;
  readonly seed: string;
  readonly winners: number;
  readonly prize: bigint;
  readonly mint: SimMint | null;
  readonly commitDeadline: number;
  readonly revealDeadline: number;
  readonly mode?: 0 | 1;
  readonly scheme?: number;
}

interface SeededBounty {
  readonly address: Address;
  readonly solution: Uint8Array;
  readonly token: TokenIxAccounts | null;
  readonly maxWinners: number;
}

async function createSeedBounty(
  world: WorldState,
  clock: SimClock,
  spec: SeedBountySpec,
): Promise<SeededBounty> {
  const puzzle = generatePuzzle({
    boxSide: spec.boxSide,
    difficulty: spec.difficulty,
    seed: spec.seed,
  });
  const id = randomBountyId();
  const { address, bump } = await findBountyAddress(spec.creator, id);
  let token: TokenIxAccounts | null = null;
  if (spec.mint) {
    const program = tokenProgramOf(spec.mint);
    token = {
      mint: spec.mint.address,
      tokenProgram: program,
      vault: await findAssociatedTokenAddress(address, program, spec.mint.address),
      account: await findAssociatedTokenAddress(spec.creator, program, spec.mint.address),
    };
  }
  runImmediately(world, clock, spec.creator, [
    createBountyIx({
      creator: spec.creator,
      bounty: address,
      bump,
      id,
      boxSide: spec.boxSide,
      maxWinners: spec.winners,
      mode: spec.mode ?? 0,
      scheme: spec.scheme ?? 0,
      prizePerWinner: spec.prize,
      commitDeadline: spec.commitDeadline,
      revealDeadline: spec.revealDeadline,
      cells: puzzle.givens,
      token,
    }),
  ]);
  return { address, solution: puzzle.solution, token, maxWinners: spec.winners };
}

async function seedCommit(
  world: WorldState,
  clock: SimClock,
  solver: Address,
  bounty: SeededBounty,
): Promise<void> {
  const { address, bump } = await findSubmissionAddress(bounty.address, solver);
  const commitment = await computeCommitment(bounty.address, solver, bounty.solution);
  runImmediately(world, clock, solver, [
    commitIx({ solver, bounty: bounty.address, submission: address, bump, commitment }),
  ]);
  world.botSolutions.set(`${bounty.address}/${solver}`, toHex(bounty.solution));
}

async function seedReveal(
  world: WorldState,
  clock: SimClock,
  solver: Address,
  bounty: SeededBounty,
  seq: number,
): Promise<void> {
  const { address } = await findSubmissionAddress(bounty.address, solver);
  const boxSide = Math.round(Math.sqrt(Math.sqrt(bounty.solution.length)));
  const ixs: SimIx[] = [
    revealIx(
      { solver, bounty: bounty.address, submission: address, solution: bounty.solution },
      boxSide,
    ),
  ];
  let tokenAccounts: TokenIxAccounts | null = null;
  if (bounty.token) {
    tokenAccounts = {
      ...bounty.token,
      account: await findAssociatedTokenAddress(
        solver,
        bounty.token.tokenProgram,
        bounty.token.mint,
      ),
    };
  }
  if (seq < bounty.maxWinners) {
    if (tokenAccounts) {
      ixs.push(
        createIdempotentIx({
          payer: solver,
          account: tokenAccounts.account,
          owner: solver,
          mint: tokenAccounts.mint,
          tokenProgram: tokenAccounts.tokenProgram,
        }),
      );
    }
    ixs.push(
      claimIx({ solver, bounty: bounty.address, submission: address, token: tokenAccounts }),
    );
  }
  await prepareInstructions(ixs);
  runImmediately(world, clock, solver, ixs);
  if (seq < bounty.maxWinners) world.botSolutions.delete(`${bounty.address}/${solver}`);
}

async function seedProof(
  world: WorldState,
  clock: SimClock,
  solver: Address,
  bounty: SeededBounty,
): Promise<void> {
  const b = world.bounties.get(bounty.address);
  if (!b) return;
  const info = schemeById(b.scheme) ?? schemeByKey("groth16-arkworks");
  const proof = randomBytes(info.stub.proofBytes);
  proof.set(stubProofTag(b.scheme, b.boxSide, b.cells, solver), 0);
  const { address: record, bump } = await findWinnerRecordAddress(bounty.address, solver);
  runImmediately(world, clock, solver, [
    submitProofIx({
      solver,
      bounty: bounty.address,
      record,
      recordBump: bump,
      proof,
      token: null,
      cost: { scheme: b.scheme, boxSide: b.boxSide },
    }),
  ]);
}

/** Fills an empty world. Leaves the clock at the present. */
export async function seedWorld(world: WorldState, clock: SimClock): Promise<void> {
  const realNow = Date.now();
  const span = 9_000;
  const startMs = realNow - span * 1000;
  const baseSlot = 380_000_000 + Math.floor(Math.random() * 1_000_000);
  const t = timeline(clock, startMs, baseSlot, span);
  t.at(0);

  const faucet = addressFromBytes(randomBytes(32));
  const issuer = addressFromBytes(randomBytes(32));
  const identity = (address: Address, label: string, kind: SimIdentity["kind"]): SimIdentity => ({
    address,
    label,
    kind,
  });
  world.identities.push(
    identity(faucet, "Faucet", "issuer"),
    identity(issuer, "Test token issuer", "issuer"),
  );
  world.lamports.set(faucet, 1_000_000_000n * LAMPORTS_PER_SOL);
  fundLamports(world, clock, issuer, 1_000n * LAMPORTS_PER_SOL);

  const creators: Address[] = [];
  for (const name of SIMULATED_CREATORS) {
    const address = addressFromBytes(randomBytes(32));
    creators.push(address);
    world.identities.push(identity(address, name, "simulated-creator"));
    fundLamports(world, clock, address, 200n * LAMPORTS_PER_SOL);
  }
  const solvers: Address[] = [];
  for (const name of SIMULATED_SOLVERS) {
    const address = addressFromBytes(randomBytes(32));
    solvers.push(address);
    world.identities.push(identity(address, name, "simulated-solver"));
    fundLamports(world, clock, address, 20n * LAMPORTS_PER_SOL);
  }
  const [kite, moss, ember] = creators as [Address, Address, Address];
  const [reed, wren, fern, quill, sable] = solvers as [Address, Address, Address, Address, Address];

  const mint = (m: Omit<SimMint, "address" | "supply">): SimMint => {
    const full: SimMint = { ...m, address: addressFromBytes(randomBytes(32)), supply: 0n };
    world.mints.set(full.address, full);
    return full;
  };
  const tusd = mint({
    program: "spl-token",
    symbol: "tUSD",
    name: "Test USD",
    decimals: 6,
    freezeAuthority: issuer,
    closeAuthority: null,
    extensions: [],
    wellKnown: true,
  });
  const zen = mint({
    program: "token-2022",
    symbol: "ZEN",
    name: "Zen Token",
    decimals: 9,
    freezeAuthority: null,
    closeAuthority: issuer,
    extensions: ["MetadataPointer", "TokenMetadata", "MintCloseAuthority"],
    wellKnown: false,
  });
  const fee = mint({
    program: "token-2022",
    symbol: "FEE",
    name: "Fee Token",
    decimals: 6,
    freezeAuthority: null,
    closeAuthority: null,
    extensions: ["TransferFeeConfig"],
    wellKnown: false,
  });
  await fundTokens(world, clock, kite, tusd, 100_000n * 10n ** 6n);
  await fundTokens(world, clock, moss, zen, 100_000n * 10n ** 9n);

  const demo = await newKeyAddress();
  world.identities.push(identity(demo, "Demo key 1", "demo"));
  fundLamports(world, clock, demo, STARTER_LAMPORTS);
  for (const m of [tusd, zen, fee])
    await fundTokens(
      world,
      clock,
      demo,
      m,
      (STARTER_TOKENS[m.symbol] ?? 0n) * 10n ** BigInt(m.decimals),
    );

  const start = t.start;
  const end = t.end;
  const sol = (whole: number) => BigInt(Math.round(whole * 1e9));

  // A 4x4 bounty past its reveal deadline: one winner paid, one still to be paid, one missed reveal.
  t.at(0);
  const settled = await createSeedBounty(world, clock, {
    creator: kite,
    boxSide: 2,
    difficulty: "medium",
    seed: "seed-settled",
    winners: 2,
    prize: sol(0.05),
    mint: null,
    commitDeadline: start + 600,
    revealDeadline: start + 600 + REVEAL_GAP + 3_600,
  });
  t.at(120);
  await seedCommit(world, clock, reed, settled);
  t.at(200);
  await seedCommit(world, clock, wren, settled);
  t.at(300);
  await seedCommit(world, clock, fern, settled);
  t.at(700);
  await seedReveal(world, clock, fern, settled, 2);
  t.at(900);
  await seedReveal(world, clock, reed, settled, 0);

  // A 9x9 bounty in its reveal phase.
  t.at(3_000);
  const revealing = await createSeedBounty(world, clock, {
    creator: moss,
    boxSide: 3,
    difficulty: "medium",
    seed: "seed-revealing",
    winners: 3,
    prize: sol(0.2),
    mint: null,
    commitDeadline: end - 1_500,
    revealDeadline: end + 7_200,
  });
  t.at(3_200);
  await seedCommit(world, clock, reed, revealing);
  t.at(4_000);
  await seedCommit(world, clock, quill, revealing);
  t.at(5_000);
  await seedCommit(world, clock, wren, revealing);
  t.at(6_000);
  await seedCommit(world, clock, sable, revealing);
  t.at(span - 1_300);
  await seedReveal(world, clock, quill, revealing, 1);
  t.at(span - 800);
  await seedReveal(world, clock, sable, revealing, 3);

  // A proof-mode bounty of the first scheme (15.10), one winner already.
  t.at(5_400);
  const proofBounty = await createSeedBounty(world, clock, {
    creator: ember,
    boxSide: 3,
    difficulty: "easy",
    seed: "seed-proof",
    winners: 3,
    prize: sol(0.25),
    mint: null,
    commitDeadline: 0,
    revealDeadline: end + 3 * 86_400,
    mode: 1,
    scheme: schemeByKey("groth16-arkworks").id,
  });
  t.at(7_000);
  await seedProof(world, clock, fern, proofBounty);

  // A 9x9 SOL bounty in its commit phase.
  t.at(7_200);
  const committing = await createSeedBounty(world, clock, {
    creator: ember,
    boxSide: 3,
    difficulty: "hard",
    seed: "seed-committing",
    winners: 5,
    prize: sol(0.1),
    mint: null,
    commitDeadline: end + 2_400,
    revealDeadline: end + 2_400 + REVEAL_GAP + 3 * 3_600,
  });
  t.at(7_500);
  await seedCommit(world, clock, wren, committing);
  t.at(8_000);
  await seedCommit(world, clock, fern, committing);

  // A tUSD bounty (SPL Token, freeze authority set).
  t.at(7_800);
  const stable = await createSeedBounty(world, clock, {
    creator: kite,
    boxSide: 3,
    difficulty: "easy",
    seed: "seed-stable",
    winners: 4,
    prize: 25n * 10n ** 6n,
    mint: tusd,
    commitDeadline: end + 6 * 3_600,
    revealDeadline: end + 30 * 3_600,
  });
  t.at(8_500);
  await seedCommit(world, clock, sable, stable);

  // A 16x16 ZEN bounty (Token-2022 with metadata and a close authority).
  t.at(8_400);
  await createSeedBounty(world, clock, {
    creator: moss,
    boxSide: 4,
    difficulty: "easy",
    seed: "seed-zen",
    winners: 1,
    prize: 500n * 10n ** 9n,
    mint: zen,
    commitDeadline: end + 12 * 3_600,
    revealDeadline: end + 48 * 3_600,
  });

  // A small 4x4 bounty, just opened.
  t.at(8_900);
  await createSeedBounty(world, clock, {
    creator: kite,
    boxSide: 2,
    difficulty: "easy",
    seed: "seed-small",
    winners: 3,
    prize: sol(0.02),
    mint: null,
    commitDeadline: end + 1_800,
    revealDeadline: end + 1_800 + REVEAL_GAP + 3_600,
  });

  t.at(span);
  world.seededAt = realNow;
}
