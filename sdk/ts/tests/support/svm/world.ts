/// <reference types="node" />
// A LiteSVM world for the SDK's flow tests: the real program loaded at the address
// the generated client exports, the real SPL Token, Token-2022 and Associated Token
// Account programs LiteSVM ships, the SDK's own LiteSVM transport, and helpers to
// move the clock, make mints and token accounts and build clients.

import {
  type Address,
  appendTransactionMessageInstructions,
  createClient,
  createTransactionMessage,
  generateKeyPairSigner,
  getTransactionEncoder,
  type Instruction,
  type KeyPairSigner,
  lamports,
  pipe,
  type Signature,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Transaction,
  type TransactionSigner,
} from "@solana/kit";
import { identity, payer, signer as signerPlugin } from "@solana/kit-plugin-signer";
import { getCreateAccountInstruction } from "@solana-program/system";
import {
  findAssociatedTokenPda,
  getCreateAssociatedTokenIdempotentInstruction,
  getFreezeAccountInstruction,
  getInitializeMint2Instruction,
  getMintSize,
  getMintToInstruction,
  getTransferCheckedInstruction,
} from "@solana-program/token";
import { SUDOKU_BOUNTY_PROGRAM_ADDRESS } from "@sudoku-bounty/client";
import { Clock, LiteSVM } from "litesvm";
import {
  createMemorySolutionStore,
  type SolutionStore,
  type SudokuBountyConfig,
  sudokuBounty,
  type Transport,
} from "../../../src/index.ts";
import { createLiteSvmScheduler, createLiteSvmTransport } from "../../../src/litesvm.ts";
import { type MintSpec, mintBytes, type TokenAccountSpec, tokenAccountBytes } from "./mints.ts";

export const PROGRAM_ID = SUDOKU_BOUNTY_PROGRAM_ADDRESS as Address;
export const SPL_TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" as Address;
export const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb" as Address;
export const ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL" as Address;
export const SYSTEM = "11111111111111111111111111111111" as Address;
export const COMPUTE_BUDGET = "ComputeBudget111111111111111111111111111111" as Address;

/** The built program, which the tests load and never rebuild. */
export const PROGRAM_PATH = new URL(
  "../../../../../target/deploy/sudoku_bounty.so",
  import.meta.url,
).pathname;

/**
 * The build with the test keys of proof schemes 1 and 2 (`devnet-test-keys`), which the tests load
 * and never rebuild. `PROGRAM_PATH` is the build without a scheme.
 */
export const DEVNET_PROGRAM_PATH = new URL(
  "../../../../../target/deploy-devnet/sudoku_bounty.so",
  import.meta.url,
).pathname;

/** The clock at the start of every test. */
export const NOW = 1_700_000_000n;
export const SLOT = 1_000n;

export const BOUNTY_SIZE = 536;
export const SUBMISSION_SIZE = 112;

/** A transaction the world's transport sent. */
export interface SentTransaction {
  readonly signature: Signature;
  /** Bytes on the wire. */
  readonly size: number;
  readonly signatureCount: number;
}

export interface ClientOptions {
  /** The wallet pays its own fees (the default of `createSudokuBountyClient`). Otherwise the relayer pays. */
  readonly selfPay?: boolean;
  readonly store?: SolutionStore;
  readonly config?: Partial<SudokuBountyConfig>;
  /** A transport to use in place of the world's. */
  readonly transport?: Transport;
}

export type World = Awaited<ReturnType<typeof createWorld>>;

export async function createWorld(
  options: {
    recentFees?: readonly bigint[];
    /** The build to load: the one without a scheme (default) or the one with schemes 1 and 2. */
    build?: "plain" | "devnet";
  } = {},
) {
  const svm = new LiteSVM();
  svm.addProgramFromFile(
    PROGRAM_ID,
    options.build === "devnet" ? DEVNET_PROGRAM_PATH : PROGRAM_PATH,
  );
  setClock(svm, SLOT, NOW);

  const inner = createLiteSvmTransport(svm, { recentFees: options.recentFees ?? [] });
  const sent: SentTransaction[] = [];
  const txEncoder = getTransactionEncoder();
  /**
   * The SDK's LiteSVM transport, with two additions that change nothing it does: a fresh
   * blockhash per request, so two transactions with equal content get distinct signatures,
   * and a record of every transaction sent.
   */
  const transport: Transport = {
    ...inner,
    async getLatestBlockhash(commitment) {
      svm.expireBlockhash();
      return inner.getLatestBlockhash(commitment);
    },
    async sendTransaction(transaction: Transaction, signature: Signature) {
      sent.push({
        signature,
        size: txEncoder.encode(transaction).length,
        signatureCount: Object.keys(transaction.signatures).length,
      });
      return inner.sendTransaction(transaction, signature);
    },
  };
  const scheduler = createLiteSvmScheduler(svm);

  /** Sets a system account's balance directly: the faucet cannot hand out large amounts. */
  function fund(address: Address, amount: bigint) {
    svm.setAccount({
      address,
      programAddress: SYSTEM,
      lamports: lamports(amount),
      data: new Uint8Array(0),
      executable: false,
      space: 0n,
    });
  }

  const relayer = await generateKeyPairSigner();
  fund(relayer.address, 1_000_000_000_000_000n);

  async function actor(sol = 100_000_000_000n): Promise<KeyPairSigner> {
    const key = await generateKeyPairSigner();
    if (sol > 0n) fund(key.address, sol);
    return key;
  }

  /** A client over this world for `wallet`; the relayer pays fees unless `selfPay`. */
  const cache = new Map<string, ReturnType<typeof buildClient>>();
  function client(wallet: TransactionSigner, opts: ClientOptions = {}) {
    // One client (and so one solution store) per wallet, unless the test asks for something else.
    if (opts.store || opts.config || opts.transport) return buildClient(wallet, opts);
    const key = `${wallet.address}|${opts.selfPay ? 1 : 0}`;
    let found = cache.get(key);
    if (!found) {
      found = buildClient(wallet, opts);
      cache.set(key, found);
    }
    return found;
  }

  function buildClient(wallet: TransactionSigner, opts: ClientOptions) {
    const base = createClient();
    const withSigners = opts.selfPay
      ? base.use(signerPlugin(wallet))
      : base.use(identity(wallet)).use(payer(relayer));
    return withSigners.use(
      sudokuBounty({
        transport: opts.transport ?? transport,
        scheduler,
        store: opts.store ?? createMemorySolutionStore(),
        pollMs: 1,
        ...opts.config,
      }),
    );
  }

  /** A client with no wallet: reads only. */
  function readClient(config: Partial<SudokuBountyConfig> = {}) {
    return createClient().use(
      sudokuBounty({
        transport,
        scheduler,
        store: createMemorySolutionStore(),
        pollMs: 1,
        ...config,
      }),
    );
  }

  // ------------------------------------------------------------------ clock

  function unix(): bigint {
    return svm.getClock().unixTimestamp;
  }

  /** Sets the clock; the slot moves forward with the time, never back. */
  function setUnix(to: bigint) {
    const clock = svm.getClock();
    const slot = clock.slot + (to > clock.unixTimestamp ? to - clock.unixTimestamp : 1n);
    svm.setClock(
      new Clock(slot, clock.epochStartTimestamp, clock.epoch, clock.leaderScheduleEpoch, to),
    );
  }

  function advance(seconds: number | bigint) {
    setUnix(unix() + BigInt(seconds));
  }

  // --------------------------------------------------------------- accounts

  const lamportsOf = (address: Address): bigint => svm.getBalance(address) ?? 0n;
  const exists = (address: Address): boolean => svm.getAccount(address).exists;
  const dataOf = (address: Address): Uint8Array => {
    const account = svm.getAccount(address);
    if (!account.exists) throw new Error(`no account ${address}`);
    return new Uint8Array(account.data);
  };
  const rent = (size: number): bigint => svm.minimumBalanceForRentExemption(BigInt(size));

  function tokenBalance(address: Address): bigint {
    const data = dataOf(address);
    return new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(64, true);
  }

  /** The token balance of the associated token account of `owner`, or 0 when it does not exist. */
  async function balanceOf(owner: Address, mint: Address, program: Address): Promise<bigint> {
    const [address] = await findAssociatedTokenPda({ owner, mint, tokenProgram: program });
    return exists(address) ? tokenBalance(address) : 0n;
  }

  async function ataOf(owner: Address, mint: Address, program: Address): Promise<Address> {
    return (await findAssociatedTokenPda({ owner, mint, tokenProgram: program }))[0];
  }

  /** Overwrites an account with these bytes, rent exempt, as owned by `owner`. */
  function setRaw(address: Address, owner: Address, data: Uint8Array, extraLamports = 0n) {
    svm.setAccount({
      address,
      programAddress: owner,
      lamports: lamports(rent(data.length) + extraLamports),
      data,
      executable: false,
      space: BigInt(data.length),
    });
  }

  /** Removes an account, as if it had been closed. */
  function remove(address: Address) {
    svm.setAccount({
      address,
      programAddress: SYSTEM,
      lamports: lamports(0n),
      data: new Uint8Array(0),
      executable: false,
      space: 0n,
    });
  }

  // ----------------------------------------------------------- plain sends

  /** Signs and sends instructions, the relayer paying, straight to LiteSVM. Throws on failure. */
  const state = { keepBlockhash: false };

  async function sendPlain(...instructions: Instruction[]) {
    const result = await sendRaw(relayer, instructions);
    if (!result.ok) {
      throw new Error(`plain transaction failed: ${result.error}\n${result.logs.join("\n")}`);
    }
    return result;
  }

  /** Signs with every signer the instructions name and sends; returns the outcome. */
  async function sendRaw(feePayer: TransactionSigner, instructions: readonly Instruction[]) {
    // A test that changes the chain while an SDK transaction is in flight keeps that transaction's blockhash valid.
    if (!state.keepBlockhash) svm.expireBlockhash();
    const message = pipe(
      createTransactionMessage({ version: "legacy" }),
      (m) => setTransactionMessageFeePayerSigner(feePayer, m),
      (m) =>
        setTransactionMessageLifetimeUsingBlockhash(
          { blockhash: svm.latestBlockhash(), lastValidBlockHeight: svm.getClock().slot + 150n },
          m,
        ),
      (m) => appendTransactionMessageInstructions(instructions, m),
    );
    const transaction = await signTransactionMessageWithSigners(message);
    const result = svm.sendTransaction(transaction);
    if ("err" in result && typeof result.err === "function") {
      const failed = result as {
        err(): unknown;
        meta(): { logs(): string[] };
      };
      return {
        ok: false as const,
        error: String(failed.err()),
        logs: failed.meta().logs(),
        transaction,
      };
    }
    return {
      ok: true as const,
      units: (result as { computeUnitsConsumed(): bigint }).computeUnitsConsumed(),
      transaction,
    };
  }

  // ------------------------------------------------------------------ mints

  /** A mint made by the token program's own instructions (SPL Token, or Token-2022 without extensions). */
  async function createMint(
    program: Address,
    opts: { decimals?: number; freeze?: boolean } = {},
  ): Promise<{ mint: Address; authority: KeyPairSigner; freezeAuthority: KeyPairSigner | null }> {
    const mint = await generateKeyPairSigner();
    const authority = await actor(1_000_000_000n);
    const freezeAuthority = opts.freeze ? await actor(1_000_000_000n) : null;
    const space = BigInt(getMintSize());
    await sendPlain(
      getCreateAccountInstruction({
        payer: relayer,
        newAccount: mint,
        lamports: rent(Number(space)),
        space,
        programAddress: program,
      }),
      getInitializeMint2Instruction(
        {
          mint: mint.address,
          decimals: opts.decimals ?? 6,
          mintAuthority: authority.address,
          freezeAuthority: freezeAuthority?.address ?? null,
        },
        { programAddress: program },
      ),
    );
    return { mint: mint.address, authority, freezeAuthority };
  }

  /** A mint whose account bytes are written by hand (extensions, or any layout). */
  async function createRawMint(
    program: Address,
    spec: MintSpec & { mintAuthority?: Address | null },
  ): Promise<{ mint: Address; authority: KeyPairSigner }> {
    const mint = await generateKeyPairSigner();
    const authority = await actor(1_000_000_000n);
    setRaw(mint.address, program, mintBytes({ mintAuthority: authority.address, ...spec }));
    return { mint: mint.address, authority };
  }

  /** The associated token account of `owner`, created if missing and funded when asked. */
  async function tokenAccount(
    program: Address,
    mint: Address,
    owner: Address,
    funding?: { authority: KeyPairSigner; amount: bigint },
  ): Promise<Address> {
    const ata = await ataOf(owner, mint, program);
    const instructions: Instruction[] = [
      getCreateAssociatedTokenIdempotentInstruction({
        payer: relayer,
        ata,
        owner,
        mint,
        systemProgram: SYSTEM,
        tokenProgram: program,
      }),
    ];
    if (funding) {
      instructions.push(
        getMintToInstruction(
          { mint, token: ata, mintAuthority: funding.authority, amount: funding.amount },
          { programAddress: program },
        ),
      );
    }
    await sendPlain(...instructions);
    return ata;
  }

  /** Freezes a token account with the mint's freeze authority. */
  async function freeze(
    program: Address,
    mint: Address,
    account: Address,
    freezeAuthority: KeyPairSigner,
  ) {
    await sendPlain(
      getFreezeAccountInstruction(
        { account, mint, owner: freezeAuthority },
        { programAddress: program },
      ),
    );
  }

  /** Moves tokens between two token accounts, signed by the owner. */
  async function transferTokens(
    program: Address,
    mint: Address,
    from: Address,
    to: Address,
    owner: KeyPairSigner,
    amount: bigint,
    decimals = 6,
  ) {
    await sendPlain(
      getTransferCheckedInstruction(
        { source: from, mint, destination: to, authority: owner, amount, decimals },
        { programAddress: program },
      ),
    );
  }

  /** Writes a token account's bytes by hand at the associated address of `owner`. */
  async function setRawTokenAccount(program: Address, spec: TokenAccountSpec): Promise<Address> {
    const ata = await ataOf(spec.owner, spec.mint, program);
    setRaw(ata, program, tokenAccountBytes(spec));
    return ata;
  }

  return {
    svm,
    transport,
    scheduler,
    sent,
    relayer,
    actor,
    fund,
    client,
    readClient,
    unix,
    setUnix,
    advance,
    lamportsOf,
    exists,
    dataOf,
    rent,
    tokenBalance,
    balanceOf,
    ataOf,
    setRaw,
    remove,
    state,
    sendPlain,
    sendRaw,
    createMint,
    createRawMint,
    tokenAccount,
    freeze,
    transferTokens,
    setRawTokenAccount,
  };
}

export function setClock(svm: LiteSVM, slot: bigint, unixTimestamp: bigint) {
  const current = svm.getClock();
  svm.setClock(
    new Clock(
      slot,
      current.epochStartTimestamp,
      current.epoch,
      current.leaderScheduleEpoch,
      unixTimestamp,
    ),
  );
}
