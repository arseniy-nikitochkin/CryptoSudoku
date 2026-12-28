// Run by round4.test.ts in a child process (L3). A call whose requests answer after 300 ms by an
// unreferenced timer: only the SDK's own request timer can keep the process alive in the meantime.
import { createClient } from "@solana/kit";
import { sudokuBounty, type Transport } from "../../../src/index.ts";

const late = <T>(value: T) =>
  new Promise<T>((resolve) => {
    setTimeout(() => resolve(value), 300).unref();
  });
const transport: Transport = {
  getClock: () => late({ value: { slot: 10n, unixTimestamp: 1_800_000_000n }, contextSlot: 10n }),
  getAccount: () => late({ value: null, contextSlot: 10n }),
  getAccounts: (addresses: readonly unknown[]) =>
    late({ value: addresses.map(() => null), contextSlot: 10n }),
  getProgramAccounts: () => late({ value: [], contextSlot: 10n }),
  getLatestBlockhash: () => late({ blockhash: "x", lastValidBlockHeight: 200n }),
  getFinalizedBlock: () => late({ blockHeight: 10n, slot: 10n }),
  sendTransaction: () => late({ preflight: "passed" as const }),
  getSignatureStatuses: () => late({ contextSlot: 10n, statuses: [] }),
  getRecentPrioritizationFees: () => late([]),
  getMinimumBalanceForRentExemption: () => late(1n),
} as unknown as Transport;

const client = createClient().use(sudokuBounty({ transport }));
console.log("started");
await client.sudokuBounty.getStatus("11111111111111111111111111111112" as never).then(
  () => undefined,
  () => undefined,
);
console.log("ended");
