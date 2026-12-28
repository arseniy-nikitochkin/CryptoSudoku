/**
 * The devnet demo key (spec 8 "Wallet", 6 row 30, 9 App row): an Ed25519 key
 * made in the browser as non-extractable and kept in IndexedDB; the same
 * address after a reload; never replaced, also when two requests race; not
 * offered when IndexedDB is refused or Ed25519 is missing; it signs no
 * message and only transactions the app approved.
 *
 * happy-dom has no IndexedDB, so these tests use `helpers/fakeIdb.ts`, a small
 * in-memory one that structured-clones what it stores and runs transactions
 * one at a time. A reload is `vi.resetModules()` with the same fake database.
 * What this cannot show is a real browser's IndexedDB: that two real tabs
 * serialise their read-write transactions is the browser's guarantee.
 */

import {
  type Address,
  appendTransactionMessageInstruction,
  blockhash,
  compileTransaction,
  createTransactionMessage,
  getAddressFromPublicKey,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type TransactionPartialSigner,
} from "@solana/kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeIdb, type FakeIdb } from "../helpers/fakeIdb.ts";

let idb: FakeIdb;
beforeEach(() => {
  vi.resetModules();
  idb = createFakeIdb();
  idb.install();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const load = () => import("../../src/features/wallet/devnetKey.ts");

function record(): { publicKey: CryptoKey; privateKey: CryptoKey } | undefined {
  return idb.data.get("sudoku-bounty")?.get("keys")?.get("devnet-demo-key") as never;
}

type SignerInput = Parameters<TransactionPartialSigner["signTransactions"]>[0][number];

/** A real transaction whose fee payer is `payer`, so that `payer` is a required signer. `tag` makes its bytes differ. */
function tx(payer: Address, tag: number) {
  const compiled = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(payer, m),
    (m) =>
      setTransactionMessageLifetimeUsingBlockhash(
        {
          blockhash: blockhash("EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG"),
          lastValidBlockHeight: 1n,
        },
        m,
      ),
    (m) =>
      appendTransactionMessageInstruction(
        {
          programAddress: "11111111111111111111111111111111" as Address,
          data: new Uint8Array([tag]),
        },
        m,
      ),
    compileTransaction,
  );
  return compiled as unknown as typeof compiled & SignerInput;
}

describe("making the key", () => {
  it("makes one when none is stored, and keeps it in IndexedDB", async () => {
    const { loadOrCreateDevnetKey } = await load();
    expect(record()).toBeUndefined();
    const key = await loadOrCreateDevnetKey();
    expect(key.address).toMatch(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
    expect(record()).toBeDefined();
  });

  it("the private key is non-extractable: exporting it is refused, in every format", async () => {
    const { loadOrCreateDevnetKey } = await load();
    await loadOrCreateDevnetKey();
    const stored = record();
    if (!stored) throw new Error("no key stored");
    expect(stored.privateKey.extractable).toBe(false);
    expect(stored.privateKey.algorithm.name).toBe("Ed25519");
    for (const format of ["pkcs8", "jwk"] as const) {
      await expect(crypto.subtle.exportKey(format, stored.privateKey)).rejects.toThrow();
    }
  });

  it("hands out no secret: the key object has an address and a signer, and the signer only signs transactions", async () => {
    const { loadOrCreateDevnetKey } = await load();
    const key = await loadOrCreateDevnetKey();
    expect(Object.keys(key).sort()).toEqual(["address", "transactionSigner"]);
    expect(Object.keys(key.transactionSigner).sort()).toEqual(["address", "signTransactions"]);
    expect(Object.isFrozen(key.transactionSigner)).toBe(true);
    expect(JSON.stringify(key)).not.toMatch(/private|secret|pkcs8/i);
  });

  it("is the same address after a reload, and still non-extractable", async () => {
    const first = await (await load()).loadOrCreateDevnetKey();
    vi.resetModules();
    const reloaded = await load();
    expect((await reloaded.loadDevnetKey())?.address).toBe(first.address);
    expect((await reloaded.loadOrCreateDevnetKey()).address).toBe(first.address);
    expect(record()?.privateKey.extractable).toBe(false);
  });

  it("loadDevnetKey makes nothing: it answers null when none is stored", async () => {
    const { loadDevnetKey } = await load();
    expect(await loadDevnetKey()).toBeNull();
    expect(record()).toBeUndefined();
    expect(idb.transactions.readwrite).toBe(0);
  });
});

describe("never replacing the key", () => {
  it("a stored key is returned as it is, and nothing is written", async () => {
    const { loadOrCreateDevnetKey } = await load();
    const first = await loadOrCreateDevnetKey();
    const writes = idb.transactions.readwrite;
    const stored = record();
    for (let i = 0; i < 3; i++) {
      expect((await loadOrCreateDevnetKey()).address).toBe(first.address);
    }
    expect(idb.transactions.readwrite).toBe(writes);
    expect(record()?.publicKey).toEqual(stored?.publicKey);
  });

  it("two requests at once end with one key, the same for both", async () => {
    const { loadOrCreateDevnetKey } = await load();
    const keys = await Promise.all([
      loadOrCreateDevnetKey(),
      loadOrCreateDevnetKey(),
      loadOrCreateDevnetKey(),
      loadOrCreateDevnetKey(),
    ]);
    expect(new Set(keys.map((k) => k.address)).size).toBe(1);
    // And the one in storage is that key.
    const again = (await (await load()).loadDevnetKey())?.address;
    expect(again).toBe(keys[0]?.address);
    expect(idb.data.get("sudoku-bounty")?.get("keys")?.size).toBe(1);
  });

  it("a key another tab stored while this one generated is the one kept", async () => {
    const { loadOrCreateDevnetKey, loadDevnetKey } = await load();
    const other = (await crypto.subtle.generateKey("Ed25519", false, [
      "sign",
      "verify",
    ])) as CryptoKeyPair;
    const original = crypto.subtle.generateKey.bind(crypto.subtle);
    let calls = 0;
    vi.spyOn(crypto.subtle, "generateKey").mockImplementation(((...args: unknown[]) => {
      calls += 1;
      // Call 1 is the support probe; call 2 is this tab's own key. Another tab's
      // key lands in the store while that one is being made.
      if (calls === 2) {
        idb.data
          .get("sudoku-bounty")
          ?.get("keys")
          ?.set("devnet-demo-key", { ...other, createdAt: 1 });
      }
      return (original as (...a: unknown[]) => Promise<unknown>)(...args);
    }) as never);
    const key = await loadOrCreateDevnetKey();
    expect(calls).toBe(2);
    // The key made here was dropped in favour of the stored one.
    const kept = await loadDevnetKey();
    expect(key.address).toBe(kept?.address);
    // The other tab's key is the one this tab ends up acting for.
    expect(key.address).toBe(await getAddressFromPublicKey(other.publicKey));
    expect(idb.data.get("sudoku-bounty")?.get("keys")?.size).toBe(1);
  });
});

describe("a browser that cannot keep a key", () => {
  it("IndexedDB refused: no key is offered, none is made, the reason is indexeddb", async () => {
    idb.refuse = true;
    const { devnetKeySupport, loadOrCreateDevnetKey, loadDevnetKey, DevnetKeyUnsupportedError } =
      await load();
    expect(await devnetKeySupport()).toEqual({ supported: false, reason: "indexeddb" });
    for (const ask of [loadOrCreateDevnetKey, loadDevnetKey]) {
      const failure = await ask().then(
        () => null,
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(DevnetKeyUnsupportedError);
      expect((failure as { reason: string }).reason).toBe("indexeddb");
    }
  });

  it("IndexedDB absent: the reason is indexeddb", async () => {
    vi.stubGlobal("indexedDB", undefined);
    const { devnetKeySupport } = await load();
    expect(await devnetKeySupport()).toEqual({ supported: false, reason: "indexeddb" });
  });

  it("IndexedDB that throws on open: the reason is indexeddb", async () => {
    vi.stubGlobal("indexedDB", {
      open: () => {
        throw new DOMException("denied", "SecurityError");
      },
    });
    const { devnetKeySupport, loadOrCreateDevnetKey } = await load();
    expect(await devnetKeySupport()).toEqual({ supported: false, reason: "indexeddb" });
    await expect(loadOrCreateDevnetKey()).rejects.toMatchObject({ reason: "indexeddb" });
  });

  it("no Ed25519 in WebCrypto: no key is offered, none is stored, the reason is ed25519", async () => {
    const original = crypto.subtle.generateKey.bind(crypto.subtle);
    vi.spyOn(crypto.subtle, "generateKey").mockImplementation(((...args: unknown[]) => {
      if (args[0] === "Ed25519") {
        return Promise.reject(new DOMException("Unrecognized name.", "NotSupportedError"));
      }
      return (original as (...a: unknown[]) => Promise<unknown>)(...args);
    }) as never);
    const { devnetKeySupport, loadOrCreateDevnetKey, DevnetKeyUnsupportedError } = await load();
    expect(await devnetKeySupport()).toEqual({ supported: false, reason: "ed25519" });
    const failure = await loadOrCreateDevnetKey().then(
      () => null,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(DevnetKeyUnsupportedError);
    expect((failure as { reason: string }).reason).toBe("ed25519");
    expect(record()).toBeUndefined();
  });

  it("a browser that can do both is supported", async () => {
    const { devnetKeySupport } = await load();
    expect(await devnetKeySupport()).toEqual({ supported: true });
  });
});

describe("what the key signs", () => {
  it("has no way to sign a message", async () => {
    const { loadOrCreateDevnetKey } = await load();
    const { transactionSigner } = await loadOrCreateDevnetKey();
    const bag = transactionSigner as unknown as Record<string, unknown>;
    expect("signMessages" in transactionSigner).toBe(false);
    expect(bag.signMessages).toBeUndefined();
    expect(bag.modifyAndSignMessages).toBeUndefined();
    expect(bag.signAndSendTransactions).toBeUndefined();
  });

  it("refuses transaction bytes the app did not approve, with DemoKeySigningRefusedError", async () => {
    const { loadOrCreateDevnetKey, DemoKeySigningRefusedError } = await load();
    const key = await loadOrCreateDevnetKey();
    const failure = await key.transactionSigner.signTransactions([tx(key.address, 1)]).then(
      () => null,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(DemoKeySigningRefusedError);
    expect((failure as Error).message).toContain(
      "signs only transactions the app's own send functions build",
    );
  });

  it("signs approved bytes, once, with a signature that verifies under its public key", async () => {
    const { loadOrCreateDevnetKey, approveForDemoKey, DemoKeySigningRefusedError } = await load();
    const key = await loadOrCreateDevnetKey();
    const transaction = tx(key.address, 2);
    approveForDemoKey(transaction.messageBytes);
    const [signed] = await key.transactionSigner.signTransactions([transaction]);
    const signature = (signed as unknown as Record<string, Uint8Array>)[key.address];
    expect(signature).toBeInstanceOf(Uint8Array);
    expect(signature?.length).toBe(64);
    expect(
      await crypto.subtle.verify(
        "Ed25519",
        record()?.publicKey as CryptoKey,
        new Uint8Array(signature as Uint8Array),
        new Uint8Array(transaction.messageBytes),
      ),
    ).toBe(true);
    // The approval is spent: the same bytes are refused the second time.
    await expect(key.transactionSigner.signTransactions([transaction])).rejects.toBeInstanceOf(
      DemoKeySigningRefusedError,
    );
  });

  it("approving one transaction approves no other", async () => {
    const { loadOrCreateDevnetKey, approveForDemoKey, DemoKeySigningRefusedError } = await load();
    const key = await loadOrCreateDevnetKey();
    approveForDemoKey(tx(key.address, 3).messageBytes);
    await expect(
      key.transactionSigner.signTransactions([tx(key.address, 4)]),
    ).rejects.toBeInstanceOf(DemoKeySigningRefusedError);
  });

  it("a batch with one unapproved transaction is refused whole, and spends no approval", async () => {
    const { loadOrCreateDevnetKey, approveForDemoKey, DemoKeySigningRefusedError } = await load();
    const key = await loadOrCreateDevnetKey();
    const approved = tx(key.address, 5);
    approveForDemoKey(approved.messageBytes);
    await expect(
      key.transactionSigner.signTransactions([approved, tx(key.address, 6)]),
    ).rejects.toBeInstanceOf(DemoKeySigningRefusedError);
    // The approved one is still approved.
    await expect(key.transactionSigner.signTransactions([approved])).resolves.toHaveLength(1);
  });

  it("a withdrawn approval signs nothing", async () => {
    const { loadOrCreateDevnetKey, approveForDemoKey, DemoKeySigningRefusedError } = await load();
    const key = await loadOrCreateDevnetKey();
    const transaction = tx(key.address, 7);
    const withdraw = approveForDemoKey(transaction.messageBytes);
    withdraw();
    await expect(key.transactionSigner.signTransactions([transaction])).rejects.toBeInstanceOf(
      DemoKeySigningRefusedError,
    );
  });
});
