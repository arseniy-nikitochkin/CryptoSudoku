/**
 * Node-only exports (`@sudoku-bounty/sdk/node`): the file solution store.
 * Browser bundles never import this module.
 */

import { mkdir, readdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import type { Signature } from "@solana/kit";
import { type SignedAttempt, SolutionStoreError } from "./errors.ts";
import {
  identityKey,
  matchesFilter,
  parseEntry,
  type SolutionIdentity,
  type SolutionStore,
  type StoredSolution,
  serializeEntry,
  settleEntry,
} from "./stores.ts";

function isCode(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === code;
}

/**
 * A store of one JSON file per entry in `directory`, created when needed.
 * Creating an entry uses an exclusive write, so an existing entry is never
 * overwritten; updates of pending commits write a temporary file and rename it.
 * Two processes updating the same entry at once are not coordinated.
 * Entries contain the plaintext solution: protect the directory.
 *
 * @param directory Where the files go.
 */
export function createFileSolutionStore(directory: string): SolutionStore {
  const path = (identity: SolutionIdentity) => `${directory}/${identityKey(identity)}.json`;
  const wrap = <T>(
    operation: SolutionStoreError["operation"],
    action: () => Promise<T>,
  ): Promise<T> =>
    action().catch((error: unknown) => {
      if (error instanceof SolutionStoreError) throw error;
      throw new SolutionStoreError(operation, "The file store refused the operation.", error);
    });
  const load = async (identity: SolutionIdentity): Promise<StoredSolution | null> => {
    try {
      return parseEntry(await readFile(path(identity), "utf8"));
    } catch (error) {
      if (isCode(error, "ENOENT")) return null;
      throw error;
    }
  };
  const replace = async (entry: StoredSolution): Promise<void> => {
    const target = path(entry);
    const temporary = `${target}.tmp`;
    await writeFile(temporary, serializeEntry(entry), { encoding: "utf8", mode: 0o600 });
    await rename(temporary, target);
  };
  return {
    kind: "file",
    put: (entry) =>
      wrap("write", async () => {
        await mkdir(directory, { recursive: true });
        try {
          await writeFile(path(entry), serializeEntry(entry), {
            encoding: "utf8",
            mode: 0o600,
            flag: "wx",
          });
          return { created: true, entry };
        } catch (error) {
          if (!isCode(error, "EEXIST")) throw error;
          const existing = await load(entry);
          if (!existing) throw error;
          return { created: false, entry: existing };
        }
      }),
    get: (identity) => wrap("read", () => load(identity)),
    list: (filter) =>
      wrap("read", async () => {
        let names: string[];
        try {
          names = await readdir(directory);
        } catch (error) {
          if (isCode(error, "ENOENT")) return [];
          throw error;
        }
        const out: StoredSolution[] = [];
        for (const name of names) {
          if (!name.endsWith(".json")) continue;
          const entry = parseEntry(await readFile(`${directory}/${name}`, "utf8"));
          if (entry && matchesFilter(entry, filter)) out.push(entry);
        }
        return out;
      }),
    addPending: (identity, attempt: SignedAttempt) =>
      wrap("pending", async () => {
        const entry = await load(identity);
        if (!entry) {
          throw new SolutionStoreError("pending", "No stored solution to record a commit on.");
        }
        await replace({ ...entry, pending: [...entry.pending, attempt] });
      }),
    clearPending: (identity, signatures: readonly Signature[], landedSlot?: bigint) =>
      wrap("pending", async () => {
        const entry = await load(identity);
        if (!entry) return;
        await replace(settleEntry(entry, signatures, landedSlot));
      }),
    delete: (identity) =>
      wrap("delete", async () => {
        try {
          await unlink(path(identity));
        } catch (error) {
          if (!isCode(error, "ENOENT")) throw error;
        }
      }),
  };
}
