// Run by file-store-security.test.ts in a child process: the umask belongs to the process, so a
// test that changes it must not share one with other tests. Argument 1 is the umask in octal,
// argument 2 the store's directory. It saves an entry, records a commit on it and settles it, so
// that every kind of write of the file store has run.
import type { Address, Signature } from "@solana/kit";
import { createFileSolutionStore } from "../../../src/node.ts";

const mask = Number.parseInt(process.argv[2] ?? "0", 8);
const directory = process.argv[3];
if (directory === undefined) throw new Error("a directory is needed");
process.umask(mask);

const identity = {
  bounty: "11111111111111111111111111111112" as Address,
  solver: "11111111111111111111111111111113" as Address,
  createdSlot: 10n,
  commitment: new Uint8Array(32).fill(7),
};
const store = createFileSolutionStore(directory);
await store.put({
  ...identity,
  solution: Uint8Array.from([1, 2, 3, 4, 3, 4, 1, 2, 2, 1, 4, 3, 4, 3, 2, 1]),
  pending: [],
});
const signature = "2".repeat(88) as Signature;
await store.addPending(identity, { signature, lastValidBlockHeight: 9n });
await store.clearPending(identity, [signature], 11n);
console.log("done");
