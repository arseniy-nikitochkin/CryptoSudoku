/**
 * Node-only exports (`@sudoku-bounty/sdk/node`): the file solution store.
 * Browser bundles never import this module.
 */

import { link, mkdir, open, readdir, readFile, rename, unlink } from "node:fs/promises";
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
 * Writes `text` to `temporary` and forces it to disk, so that what is renamed or linked into place
 * is whole: a crash leaves the old file or the new one, never half of one.
 */
async function writeDurably(temporary: string, text: string, flags = "w"): Promise<void> {
  const handle = await open(temporary, flags, 0o600);
  try {
    await handle.writeFile(text, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/**
 * A store of one JSON file per entry in `directory`, created when needed.
 * Every write goes to a temporary file first, is forced to disk and is then put in place whole:
 * creating an entry links the temporary file to the entry's name, which fails when the name is
 * taken, so an existing entry is never overwritten; updates of pending commits rename it over the
 * entry. A file that cannot be read as an entry (a crash or a full disk left it truncated) does
 * not block a new entry of the same identity: it is renamed aside to `<name>.unreadable-<n>`, never
 * deleted, and `list` skips it. On a file system
 * without hard links the entry's file is created directly (exclusively, never over another), so
 * the entry is visible while it is being written: a reader in that moment sees a file that is not
 * yet an entry, which `list` skips and a concurrent `put` of the same identity would set aside.
 * Two processes updating the same entry at once are not coordinated.
 * Entries contain the plaintext solution: protect the directory.
 *
 * @param directory Where the files go.
 */
export function createFileSolutionStore(directory: string): SolutionStore {
  const path = (identity: SolutionIdentity) => `${directory}/${identityKey(identity)}.json`;
  let counter = 0;
  const unique = (target: string, tag: string) =>
    `${target}.${tag}-${process.pid}-${Date.now()}-${counter++}`;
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
    await writeDurably(temporary, serializeEntry(entry));
    await rename(temporary, target);
  };
  /** Links a whole new file to `target`; false when the name is taken. */
  const create = async (target: string, text: string): Promise<boolean> => {
    const temporary = unique(target, "new");
    await writeDurably(temporary, text);
    try {
      await link(temporary, target);
      return true;
    } catch (error) {
      if (isCode(error, "EEXIST")) return false;
      // A file system without hard links: create the entry's file exclusively instead ("wx" fails
      // when the name is taken). A crash in the middle leaves a truncated file, which `put` sets
      // aside like any file that is not an entry.
      try {
        await writeDurably(target, text, "wx");
        return true;
      } catch (fallback) {
        if (isCode(fallback, "EEXIST")) return false;
        throw fallback;
      }
    } finally {
      await unlink(temporary).catch(() => {});
    }
  };
  return {
    kind: "file",
    put: (entry) =>
      wrap("write", async () => {
        await mkdir(directory, { recursive: true });
        const target = path(entry);
        const text = serializeEntry(entry);
        for (let attempt = 0; attempt < 3; attempt++) {
          if (await create(target, text)) return { created: true, entry };
          const existing = await load(entry);
          if (existing) return { created: false, entry: existing };
          // The name is taken by a file that is not an entry: keep its bytes, make room.
          await rename(target, unique(target, "unreadable")).catch((error: unknown) => {
            if (!isCode(error, "ENOENT")) throw error;
          });
        }
        throw new SolutionStoreError("write", "The entry's file could not be created.");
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
          let text: string;
          try {
            text = await readFile(`${directory}/${name}`, "utf8");
          } catch (error) {
            if (isCode(error, "ENOENT")) continue;
            throw error;
          }
          // A file that is not an entry (truncated) is skipped, and left where it is.
          const entry = parseEntry(text);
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
