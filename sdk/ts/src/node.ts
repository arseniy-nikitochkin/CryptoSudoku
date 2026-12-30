/**
 * Node-only exports (`@sudoku-bounty/sdk/node`): the file solution store.
 * Browser bundles never import this module.
 */

import { randomBytes } from "node:crypto";
import { chmod, link, mkdir, open, readdir, readFile, rename, unlink } from "node:fs/promises";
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

/** The saves and updates of entries in this process, one after another, for every file store. */
let saves: Promise<unknown> = Promise.resolve();

function inTurn<T>(action: () => Promise<T>): Promise<T> {
  const result = saves.then(action);
  saves = result.catch(() => {});
  return result;
}

const sleep = (milliseconds: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

/**
 * Writes `text` to `temporary` and forces it to disk, so that what is renamed or linked into place
 * is whole: a crash leaves the old file or the new one, never half of one.
 */
async function writeDurably(temporary: string, text: string, flags = "wx"): Promise<void> {
  const handle = await open(temporary, flags, 0o600);
  try {
    await handle.writeFile(text, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/**
 * Creates `directory` and the parents that are missing, each with mode 0700 whatever the umask is.
 * A directory that exists already is not changed. Platforms without modes (Windows) are left alone.
 */
async function makeDirectories(directory: string): Promise<void> {
  if (process.platform === "win32") {
    await mkdir(directory, { recursive: true });
    return;
  }
  try {
    await mkdir(directory, { mode: 0o700 });
  } catch (error) {
    if (isCode(error, "EEXIST")) return;
    const cut = directory.lastIndexOf("/");
    if (!isCode(error, "ENOENT") || cut <= 0) throw error;
    // The parent is missing: make it first, then this one. One level at a time, because a
    // directory made with a mode the umask cut could not hold the next one.
    await makeDirectories(directory.slice(0, cut));
    await makeDirectories(directory);
    return;
  }
  // The umask can only remove bits from the mode given to `mkdir`: set it again.
  await chmod(directory, 0o700);
}

/**
 * A store of one JSON file per entry in `directory`, created when needed.
 * Every write goes to a temporary file first, is forced to disk and is then put in place whole:
 * creating an entry links the temporary file to the entry's name, which fails when the name is
 * taken, so an existing entry is never overwritten; updates of pending commits rename it over the
 * entry. A file that cannot be read as an entry (a crash or a full disk left it truncated) does
 * not block a new entry of the same identity: it is renamed aside to `<name>.unreadable-<n>`, never
 * deleted, and `list` skips it. Saves and updates run one after
 * another within a process, across all stores, so one of several saves of an identity creates the
 * entry and the others find it. On a file system without hard links the entry's file is created
 * directly (exclusively, never over another), so the entry is visible to other processes while it
 * is being written: a file that is not an entry is read again every 50 ms for up to half a second
 * before it is set aside.
 * Of two processes updating the same entry at once, one update can be lost. An operation that
 * never ends (a network mount that hangs) holds up the other saves and updates of the process.
 * Entries contain the plaintext solution: protect the directory.
 *
 * The directories it creates have mode 0700, whatever the umask is; one that exists is not
 * changed. One store must hold the solutions of one cluster only.
 *
 * @param directory Where the files go.
 */
export function createFileSolutionStore(directory: string): SolutionStore {
  const path = (identity: SolutionIdentity) => `${directory}/${identityKey(identity)}.json`;
  // Random bytes, so that a name cannot be guessed and planted as a link by another user.
  const unique = (target: string, tag: string) =>
    `${target}.${tag}-${process.pid}-${randomBytes(12).toString("hex")}`;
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
    // A name of its own, so two writers of one entry never share a temporary file; it does not
    // end in `.json`, so a leftover one is never read as an entry.
    const temporary = unique(target, "tmp");
    try {
      await writeDurably(temporary, serializeEntry(entry));
      await rename(temporary, target);
    } catch (error) {
      await unlink(temporary).catch(() => {});
      throw error;
    }
  };
  /** Links a whole new file to `target`; false when the name is taken. */
  const create = async (target: string, text: string): Promise<boolean> => {
    const temporary = unique(target, "new");
    try {
      await writeDurably(temporary, text);
    } catch (error) {
      await unlink(temporary).catch(() => {});
      throw error;
    }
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
      wrap("write", () =>
        inTurn(async () => {
          await makeDirectories(directory);
          const target = path(entry);
          const text = serializeEntry(entry);
          attempts: for (let attempt = 0; attempt < 3; attempt++) {
            if (await create(target, text)) return { created: true, entry };
            // Another process may still be writing the file: read it again for up to half a
            // second before taking it for a damaged one.
            for (let round = 0; round <= 10; round++) {
              if (round > 0) await sleep(50);
              let text: string;
              try {
                text = await readFile(target, "utf8");
              } catch (error) {
                if (isCode(error, "ENOENT")) continue attempts;
                throw error;
              }
              const existing = parseEntry(text);
              if (existing) return { created: false, entry: existing };
            }
            // The name is taken by a file that is not an entry: keep its bytes, make room.
            await rename(target, unique(target, "unreadable")).catch((error: unknown) => {
              if (!isCode(error, "ENOENT")) throw error;
            });
          }
          throw new SolutionStoreError("write", "The entry's file could not be created.");
        }),
      ),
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
      wrap("pending", () =>
        inTurn(async () => {
          const entry = await load(identity);
          if (!entry) {
            throw new SolutionStoreError("pending", "No stored solution to record a commit on.");
          }
          await replace({ ...entry, pending: [...entry.pending, attempt] });
        }),
      ),
    clearPending: (identity, signatures: readonly Signature[], landedSlot?: bigint) =>
      wrap("pending", () =>
        inTurn(async () => {
          const entry = await load(identity);
          if (!entry) return;
          await replace(settleEntry(entry, signatures, landedSlot));
        }),
      ),
    delete: (identity) =>
      wrap("delete", () =>
        inTurn(async () => {
          try {
            await unlink(path(identity));
          } catch (error) {
            if (!isCode(error, "ENOENT")) throw error;
          }
        }),
      ),
  };
}
