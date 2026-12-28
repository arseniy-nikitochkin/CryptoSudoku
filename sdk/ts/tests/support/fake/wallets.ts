/**
 * Wallets for the landing tests: a real in-memory key, and wrappers that
 * replace the blockhash, change the fee, refuse a signature, or can only sign
 * and send. Keys are generated in memory and never leave the test.
 */

import {
  type Address,
  createSignerFromKeyPair,
  generateKeyPair,
  getAddressFromPublicKey,
  getBase58Decoder,
  getCompiledTransactionMessageDecoder,
  getCompiledTransactionMessageEncoder,
  type KeyPairSigner,
  type Signature,
  signBytes,
  type Transaction,
  type TransactionModifyingSigner,
  type TransactionPartialSigner,
  type TransactionSendingSigner,
} from "@solana/kit";
import { COMPUTE_BUDGET } from "./wire.ts";

export interface TestKey {
  readonly address: Address;
  readonly signer: KeyPairSigner;
  readonly keyPair: CryptoKeyPair;
}

export async function newKey(): Promise<TestKey> {
  const keyPair = await generateKeyPair();
  const address = await getAddressFromPublicKey(keyPair.publicKey);
  const signer = await createSignerFromKeyPair(keyPair);
  return { address, signer, keyPair };
}

/** Re-signs a message whose bytes were changed. */
async function resign(
  key: TestKey,
  original: Transaction,
  messageBytes: Transaction["messageBytes"],
): Promise<Transaction> {
  const signature = await signBytes(key.keyPair.privateKey, messageBytes);
  return {
    ...original,
    messageBytes,
    signatures: { ...original.signatures, [key.address]: signature },
  } as Transaction;
}

async function sign(key: TestKey, tx: Transaction): Promise<Transaction> {
  return resign(key, tx, tx.messageBytes);
}

export interface WalletProbe {
  /** Number of times the wallet was asked to sign. */
  asked: number;
  /** Signatures it returned, in order. */
  returned: Signature[];
}

type Mutate = (
  compiled: ReturnType<ReturnType<typeof getCompiledTransactionMessageDecoder>["decode"]>,
) => ReturnType<ReturnType<typeof getCompiledTransactionMessageDecoder>["decode"]>;

/**
 * A wallet that returns the signed transaction after applying `mutate` to its
 * message (nothing when omitted). `refuse(n)` is asked before the nth signing
 * (1-based) and throws to refuse it. `log` receives one line per signing.
 */
export function modifyingWallet(
  key: TestKey,
  options: {
    mutate?: Mutate;
    refuse?: (nth: number) => Error | null;
    onSign?: (nth: number) => void;
    probe?: WalletProbe;
  } = {},
): TransactionModifyingSigner {
  const probe = options.probe ?? { asked: 0, returned: [] };
  return {
    address: key.address,
    async modifyAndSignTransactions(transactions) {
      const out: Transaction[] = [];
      for (const tx of transactions) {
        probe.asked++;
        const refused = options.refuse?.(probe.asked);
        if (refused) throw refused;
        options.onSign?.(probe.asked);
        let signed: Transaction;
        if (options.mutate) {
          const decoder = getCompiledTransactionMessageDecoder();
          const encoder = getCompiledTransactionMessageEncoder();
          const compiled = options.mutate(decoder.decode(tx.messageBytes));
          signed = await resign(key, tx, encoder.encode(compiled) as Transaction["messageBytes"]);
        } else {
          signed = await sign(key, tx);
        }
        const sig = signed.signatures[key.address];
        if (sig) probe.returned.push(getBase58Decoder().decode(sig) as Signature);
        out.push(signed as Transaction);
      }
      return out as never;
    },
  };
}

/** A partial signer that can refuse the nth signing and reports each one. */
export function partialWallet(
  key: TestKey,
  options: {
    refuse?: (nth: number) => Error | null;
    onSign?: (nth: number) => void;
    probe?: WalletProbe;
  } = {},
): TransactionPartialSigner {
  const probe = options.probe ?? { asked: 0, returned: [] };
  return {
    address: key.address,
    async signTransactions(transactions) {
      const out: Record<string, never>[] = [];
      for (const tx of transactions) {
        probe.asked++;
        const refused = options.refuse?.(probe.asked);
        if (refused) throw refused;
        options.onSign?.(probe.asked);
        const signed = await sign(key, tx);
        const sig = signed.signatures[key.address];
        if (sig) probe.returned.push(getBase58Decoder().decode(sig) as Signature);
        out.push({ [key.address]: sig } as never);
      }
      return out;
    },
  };
}

/** A wallet that can only sign and send by itself. */
export function sendOnlyWallet(key: TestKey, probe: WalletProbe = { asked: 0, returned: [] }) {
  const wallet: TransactionSendingSigner = {
    address: key.address,
    async signAndSendTransactions(transactions) {
      probe.asked += transactions.length;
      return transactions.map(() => new Uint8Array(64) as never);
    },
  };
  return { wallet, probe };
}

/** Replaces the blockhash with another valid-looking one. */
export function replaceBlockhash(blockhash: string): Mutate {
  return (compiled) => ({ ...compiled, lifetimeToken: blockhash }) as typeof compiled;
}

/** Rewrites the compute unit price instruction to `price` micro-lamports. */
export function replacePrice(price: bigint): Mutate {
  return (compiled) => {
    const keys = (compiled as { staticAccounts: Address[] }).staticAccounts;
    const instructions = (
      compiled as { instructions: { programAddressIndex: number; data?: Uint8Array }[] }
    ).instructions.map((ix) => {
      if (keys[ix.programAddressIndex] !== COMPUTE_BUDGET) return ix;
      if (!ix.data || ix.data[0] !== 3 || ix.data.length !== 9) return ix;
      const data = new Uint8Array(9);
      data[0] = 3;
      new DataView(data.buffer).setBigUint64(1, price, true);
      return { ...ix, data };
    });
    return { ...compiled, instructions } as typeof compiled;
  };
}

/** Rewrites the compute unit limit instruction to `units`. */
export function replaceLimit(units: number): Mutate {
  return (compiled) => {
    const keys = (compiled as { staticAccounts: Address[] }).staticAccounts;
    const instructions = (
      compiled as { instructions: { programAddressIndex: number; data?: Uint8Array }[] }
    ).instructions.map((ix) => {
      if (keys[ix.programAddressIndex] !== COMPUTE_BUDGET) return ix;
      if (!ix.data || ix.data[0] !== 2 || ix.data.length !== 5) return ix;
      const data = new Uint8Array(5);
      data[0] = 2;
      new DataView(data.buffer).setUint32(1, units, true);
      return { ...ix, data };
    });
    return { ...compiled, instructions } as typeof compiled;
  };
}

/** Applies several mutations in order. */
export function chain(...mutations: Mutate[]): Mutate {
  return (compiled) => mutations.reduce((value, mutate) => mutate(value), compiled);
}

const SYSTEM_PROGRAM = "11111111111111111111111111111111" as Address;

/** Appends a System Program transfer out of the fee payer, as a hostile wallet would. */
export function addTransfer(lamports: bigint): Mutate {
  return (compiled) => {
    const message = compiled as unknown as {
      staticAccounts: Address[];
      instructions: { programAddressIndex: number; accountIndices?: number[]; data?: Uint8Array }[];
    };
    const accounts = [...message.staticAccounts];
    let index = accounts.indexOf(SYSTEM_PROGRAM);
    if (index < 0) {
      accounts.push(SYSTEM_PROGRAM);
      index = accounts.length - 1;
    }
    const data = new Uint8Array(12);
    const view = new DataView(data.buffer);
    view.setUint32(0, 2, true);
    view.setBigUint64(4, lamports, true);
    return {
      ...compiled,
      staticAccounts: accounts,
      instructions: [
        ...message.instructions,
        { programAddressIndex: index, accountIndices: [0, 0], data },
      ],
    } as unknown as typeof compiled;
  };
}
