import {
  type Address,
  createSignerFromKeyPair,
  generateKeyPair,
  getBase64Decoder,
  type KeyPairSigner,
  type ReadonlyUint8Array,
  type TransactionPartialSigner,
} from "@solana/kit";

/*
 * The devnet demo key (spec 8 "Wallet", 6 row 30): an Ed25519 key that the
 * app generates in this browser with WebCrypto as non-extractable, and keeps
 * in IndexedDB. A `CryptoKey` survives IndexedDB's structured clone with its
 * `extractable` flag, so the stored private key stays non-extractable: no
 * script, the app's own included, can read its secret, though any script in
 * the app's origin can sign with it while a page is open.
 *
 * One key per browser. It is generated only when none is stored, and a stored
 * key is never replaced, also when two tabs ask at once: the check and the
 * write happen in one IndexedDB read-write transaction, which the browser runs
 * one at a time. The app never deletes it: stopping using it leaves it stored,
 * and choosing it again finds the same key. A new key is written with strict
 * durability, and the app asks the browser to keep its storage
 * (`navigator.storage.persist()`). When IndexedDB is refused or WebCrypto has
 * no Ed25519, no key is offered (`devnetKeySupport`). Clearing the site's
 * data, or the browser removing it, loses the key and what its address holds.
 *
 * Signing: the key's signer never signs a message (it has no
 * `signMessages`), and signs a transaction only when the app's own send
 * function approved its exact message bytes first (`approveForDemoKey`). The
 * devnet gateway approves a message after checking it is one of the app's own
 * transactions (`chain/devnet/signer.ts`), and withdraws the approval when the
 * key did not sign it.
 *
 * Browser only, and loaded on demand: it holds Kit's key and signer modules.
 */

const DB_NAME = "sudoku-bounty";
const DB_VERSION = 1;
const STORE = "keys";
/** The record's key in the store. */
export const DEVNET_KEY_RECORD = "devnet-demo-key";

/** What IndexedDB holds: the key pair as WebCrypto made it. */
interface StoredKeyPair {
  readonly publicKey: CryptoKey;
  readonly privateKey: CryptoKey;
  readonly createdAt: number;
}

/** Why no devnet demo key can be offered in this browser. */
export type DevnetKeyUnsupportedReason = "indexeddb" | "ed25519";

/** Whether this browser can make and keep a devnet demo key. */
export type DevnetKeySupport =
  | { readonly supported: true }
  | { readonly supported: false; readonly reason: DevnetKeyUnsupportedReason };

/** Thrown when a devnet demo key is asked for in a browser that cannot keep one. */
export class DevnetKeyUnsupportedError extends Error {
  readonly reason: DevnetKeyUnsupportedReason;

  constructor(reason: DevnetKeyUnsupportedReason) {
    super(
      reason === "indexeddb"
        ? "This browser refuses IndexedDB, so it cannot keep a devnet demo key."
        : "This browser's WebCrypto has no Ed25519, so it cannot make a devnet demo key.",
    );
    this.name = "DevnetKeyUnsupportedError";
    this.reason = reason;
  }
}

/** Thrown when something asks the devnet demo key to sign a transaction the app did not approve. */
export class DemoKeySigningRefusedError extends Error {
  constructor() {
    super(
      "The devnet demo key signs only transactions the app's own send functions build. This one was not.",
    );
    this.name = "DemoKeySigningRefusedError";
  }
}

/** The devnet demo key as the app uses it: its address and its guarded signer. */
export interface DevnetDemoKey {
  readonly address: Address;
  /** Signs approved transactions only, and no message. */
  readonly transactionSigner: TransactionPartialSigner;
}

// ---------------------------------------------------------------- support

let ed25519: Promise<boolean> | null = null;

/** Whether WebCrypto can generate a non-extractable Ed25519 key. Probed once. */
function hasEd25519(): Promise<boolean> {
  ed25519 ??= (async () => {
    try {
      if (typeof crypto === "undefined" || !crypto.subtle) return false;
      const probe = await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"]);
      return "privateKey" in probe;
    } catch {
      return false;
    }
  })();
  return ed25519;
}

/** Whether IndexedDB opens here. */
async function hasIndexedDb(): Promise<boolean> {
  try {
    const db = await openDb();
    db.close();
    return true;
  } catch {
    return false;
  }
}

/** Whether this browser can make and keep a devnet demo key: IndexedDB and Ed25519. */
export async function devnetKeySupport(): Promise<DevnetKeySupport> {
  if (!(await hasIndexedDb())) return { supported: false, reason: "indexeddb" };
  if (!(await hasEd25519())) return { supported: false, reason: "ed25519" };
  return { supported: true };
}

// ---------------------------------------------------------------- IndexedDB

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new DevnetKeyUnsupportedError("indexeddb"));
      return;
    }
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (error) {
      reject(error);
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new DevnetKeyUnsupportedError("indexeddb"));
    request.onblocked = () => reject(new DevnetKeyUnsupportedError("indexeddb"));
  });
}

function isStoredKeyPair(value: unknown): value is StoredKeyPair {
  return (
    typeof value === "object" &&
    value !== null &&
    "publicKey" in value &&
    "privateKey" in value &&
    typeof CryptoKey === "function" &&
    value.publicKey instanceof CryptoKey &&
    value.privateKey instanceof CryptoKey
  );
}

/**
 * Runs one transaction on the key store and resolves with what `body` settles.
 * Writes are strictly durable: the transaction completes only once the key is
 * on disk. A failed request rejects with its own error.
 */
async function withStore<T>(
  mode: IDBTransactionMode,
  body: (store: IDBObjectStore, settle: (value: T) => void) => void,
): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode, { durability: "strict" });
      let result: { value: T } | null = null;
      let settled = false;
      const fail = (error: unknown) => {
        if (settled) return;
        settled = true;
        reject(error);
      };
      tx.oncomplete = () => {
        if (settled) return;
        settled = true;
        if (result) resolve(result.value);
        else reject(new Error("The key store transaction ended without a result."));
      };
      // A request's error reaches the transaction as this event; `tx.error` is set only on abort.
      tx.onerror = (event) => {
        const request = event.target instanceof IDBRequest ? event.target : null;
        fail(
          request?.error ?? new Error("The browser could not read or write the devnet demo key."),
        );
      };
      tx.onabort = () =>
        fail(tx.error ?? new Error("The browser stopped writing the devnet demo key."));
      body(tx.objectStore(STORE), (value) => {
        result = { value };
      });
    });
  } finally {
    db.close();
  }
}

/** The stored key pair, or null. */
function readStored(): Promise<StoredKeyPair | null> {
  return withStore<StoredKeyPair | null>("readonly", (store, settle) => {
    const request = store.get(DEVNET_KEY_RECORD);
    request.onsuccess = () => settle(isStoredKeyPair(request.result) ? request.result : null);
  });
}

/**
 * Stores `candidate` unless a key is stored already, in one read-write
 * transaction, and resolves with the key that is stored afterwards: the
 * existing one when there was one, so a stored key is never replaced.
 */
function storeIfAbsent(candidate: StoredKeyPair): Promise<StoredKeyPair> {
  return withStore<StoredKeyPair>("readwrite", (store, settle) => {
    const request = store.get(DEVNET_KEY_RECORD);
    request.onsuccess = () => {
      if (isStoredKeyPair(request.result)) {
        settle(request.result);
        return;
      }
      store.add(candidate, DEVNET_KEY_RECORD).onsuccess = () => settle(candidate);
    };
  });
}

// ---------------------------------------------------------------- signing

const approved = new Set<string>();
const base64 = getBase64Decoder();

function messageKey(bytes: ReadonlyUint8Array): string {
  return base64.decode(bytes);
}

/**
 * Lets the devnet demo key sign the transaction whose message is
 * `messageBytes`, once. Only the app's own send functions call this, for a
 * transaction they built for this program (spec 8 "Wallet", 7.2). Returns a
 * function that withdraws the approval if the send stops before signing.
 */
export function approveForDemoKey(messageBytes: ReadonlyUint8Array): () => void {
  const key = messageKey(messageBytes);
  approved.add(key);
  return () => {
    approved.delete(key);
  };
}

/** A signer that signs approved transactions only, and has no way to sign a message. */
function guard(inner: KeyPairSigner): TransactionPartialSigner {
  return Object.freeze({
    address: inner.address,
    async signTransactions(transactions, config) {
      const keys = transactions.map((t) => messageKey(t.messageBytes));
      if (keys.some((key) => !approved.has(key))) throw new DemoKeySigningRefusedError();
      for (const key of keys) approved.delete(key);
      return inner.signTransactions(transactions, config);
    },
  } satisfies TransactionPartialSigner);
}

async function toDemoKey(stored: StoredKeyPair): Promise<DevnetDemoKey> {
  const signer = await createSignerFromKeyPair({
    publicKey: stored.publicKey,
    privateKey: stored.privateKey,
  });
  return { address: signer.address, transactionSigner: guard(signer) };
}

// ---------------------------------------------------------------- the key

/** The stored devnet demo key, or null when none is stored. Rejects when the browser cannot keep one. */
export async function loadDevnetKey(): Promise<DevnetDemoKey | null> {
  const support = await devnetKeySupport();
  if (!support.supported) throw new DevnetKeyUnsupportedError(support.reason);
  const stored = await readStored();
  return stored ? toDemoKey(stored) : null;
}

/**
 * The devnet demo key: the stored one, or a new one when none is stored. A
 * new one is generated with a non-extractable private key and kept only if no
 * other tab stored one meanwhile.
 */
export async function loadOrCreateDevnetKey(): Promise<DevnetDemoKey> {
  const support = await devnetKeySupport();
  if (!support.supported) throw new DevnetKeyUnsupportedError(support.reason);
  const existing = await readStored();
  if (existing) return toDemoKey(existing);
  const pair = await generateKeyPair(false);
  if (pair.privateKey.extractable) throw new Error("WebCrypto made an extractable private key.");
  const kept = await storeIfAbsent({
    publicKey: pair.publicKey,
    privateKey: pair.privateKey,
    createdAt: Date.now(),
  });
  askToPersist();
  return toDemoKey(kept);
}

/**
 * Asks the browser to keep this site's storage, so that it does not remove
 * the key under storage pressure. The browser may refuse; nothing depends on
 * the answer.
 */
function askToPersist(): void {
  try {
    void navigator.storage?.persist?.().catch(() => {});
  } catch {
    // No StorageManager here.
  }
}
