/**
 * Spec 7.2 "Solution storage": the file store creates its directories and files readable and
 * writable by their owner only, and a temporary file exclusively, under a name that cannot be
 * guessed, so that a link placed there by another user is not followed.
 *
 * The umask belongs to the process, so the tests that set it run a child process.
 */

import { spawn } from "node:child_process";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Address } from "@solana/kit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SolutionStoreError } from "../../src/index.ts";

// Two seams on the store's own imports: the random bytes of its temporary names can be fixed by a
// test, and every file it opens is recorded. Without a test asking, both pass through.
const seams = vi.hoisted(() => ({
  fixedRandom: null as string | null,
  opened: [] as string[],
}));
vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  return {
    ...actual,
    randomBytes: (size: number) =>
      seams.fixedRandom === null
        ? actual.randomBytes(size)
        : { toString: () => seams.fixedRandom as string },
  };
});
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    open: (...args: Parameters<typeof actual.open>) => {
      seams.opened.push(String(args[0]));
      return actual.open(...args);
    },
  };
});

const { createFileSolutionStore } = await import("../../src/node.ts");

const here = dirname(fileURLToPath(import.meta.url));
const CHILD = join(here, "child", "store-modes-child.ts");
const SOLUTION = Uint8Array.from([1, 2, 3, 4, 3, 4, 1, 2, 2, 1, 4, 3, 4, 3, 2, 1]);
const identity = {
  bounty: "11111111111111111111111111111112" as Address,
  solver: "11111111111111111111111111111113" as Address,
  createdSlot: 10n,
  commitment: new Uint8Array(32).fill(7),
};
const entryOf = () => ({ ...identity, solution: SOLUTION, pending: [] });

const cleanup: string[] = [];
async function scratch(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "sudoku-store-security-"));
  cleanup.push(dir);
  return dir;
}
afterEach(async () => {
  seams.fixedRandom = null;
  seams.opened.length = 0;
  for (const dir of cleanup.splice(0)) await rm(dir, { recursive: true, force: true });
});

const modeOf = async (path: string) => (await stat(path)).mode & 0o777;

async function runChild(mask: string, directory: string): Promise<void> {
  const child = spawn(process.execPath, [CHILD, mask, directory], {
    cwd: join(here, "..", ".."),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk: Buffer) => {
    output += chunk.toString();
  });
  child.stderr.on("data", (chunk: Buffer) => {
    output += chunk.toString();
  });
  const code = await new Promise<number | null>((resolve) => {
    const kill = setTimeout(() => child.kill("SIGKILL"), 60_000);
    child.on("exit", (status) => {
      clearTimeout(kill);
      resolve(status);
    });
  });
  expect(code, output).toBe(0);
  expect(output).toContain("done");
}

// Modes and symbolic links are not those of a POSIX system on Windows.
const posix = describe.skipIf(process.platform === "win32");

posix("modes of what the file store creates, under a permissive umask", () => {
  it("creates every missing directory with mode 0700 and every file with an owner-only mode", async () => {
    const root = await scratch();
    const store = join(root, "a", "b", "c", "solutions");
    await runChild("000", store);
    for (const dir of ["a", "a/b", "a/b/c", "a/b/c/solutions"]) {
      expect((await modeOf(join(root, dir))).toString(8), dir).toBe("700");
    }
    const names = await readdir(store);
    expect(names.filter((n) => n.endsWith(".json"))).toHaveLength(1);
    for (const name of names) {
      const mode = await modeOf(join(store, name));
      expect(mode & 0o077, `${name} is not readable or writable by others`).toBe(0);
      expect(mode & 0o600, `${name} is the owner's`).toBe(0o600);
    }
    // No temporary file is left behind.
    expect(names.filter((n) => !n.endsWith(".json"))).toEqual([]);
  });

  it("changes no directory that exists: the parents and the store's own directory keep their mode", async () => {
    const root = await scratch();
    await mkdir(join(root, "keep", "solutions"), { recursive: true });
    await chmod(join(root, "keep"), 0o755);
    await chmod(join(root, "keep", "solutions"), 0o750);
    await runChild("000", join(root, "keep", "solutions"));
    expect((await modeOf(join(root, "keep"))).toString(8)).toBe("755");
    expect((await modeOf(join(root, "keep", "solutions"))).toString(8)).toBe("750");
    // A missing directory below an existing one is made private, the existing one is left alone.
    await runChild("000", join(root, "keep", "more", "solutions"));
    expect((await modeOf(join(root, "keep"))).toString(8)).toBe("755");
    expect((await modeOf(join(root, "keep", "more"))).toString(8)).toBe("700");
    expect((await modeOf(join(root, "keep", "more", "solutions"))).toString(8)).toBe("700");
  });

  it("under an umask that takes the owner's bits away, a directory is still 0700 and usable", async () => {
    const root = await scratch();
    await runChild("277", join(root, "x", "solutions"));
    expect((await modeOf(join(root, "x"))).toString(8)).toBe("700");
    expect((await modeOf(join(root, "x", "solutions"))).toString(8)).toBe("700");
  });

  it("also under the usual umask", async () => {
    const root = await scratch();
    await runChild("022", join(root, "x", "solutions"));
    expect((await modeOf(join(root, "x"))).toString(8)).toBe("700");
    expect((await modeOf(join(root, "x", "solutions"))).toString(8)).toBe("700");
  });
});

posix("a link placed under a temporary name is not followed", () => {
  // With the random part fixed by the test, the temporary names of one entry are known, as they
  // were when they came from the process id, the time and a counter. A link planted at each of
  // them, pointing at a file the store has no business with, must not make the store write there.
  const FIXED = "ab".repeat(12);

  async function plant(directory: string, tags: string[], victim: string) {
    const target = `${directory}/${[
      identity.bounty,
      identity.solver,
      identity.createdSlot,
      Buffer.from(identity.commitment).toString("hex"),
    ].join(".")}.json`;
    const names: string[] = [];
    for (const tag of tags) {
      const name = `${target}.${tag}-${process.pid}-${FIXED}`;
      await symlink(victim, name);
      names.push(name);
    }
    return names;
  }

  it("a new entry: the link's target, an existing file, keeps its bytes", async () => {
    const root = await scratch();
    const directory = join(root, "solutions");
    await mkdir(directory);
    const victim = join(root, "victim.txt");
    await writeFile(victim, "precious", "utf8");
    await plant(directory, ["new"], victim);
    seams.fixedRandom = FIXED;
    const store = createFileSolutionStore(directory);
    const outcome = await store.put(entryOf()).then(
      () => "stored" as const,
      (error: unknown) => error,
    );
    if (outcome !== "stored") expect(outcome).toBeInstanceOf(SolutionStoreError);
    expect(await readFile(victim, "utf8")).toBe("precious");
  });

  it("a new entry: the link's target, a file that does not exist, is not created", async () => {
    const root = await scratch();
    const directory = join(root, "solutions");
    await mkdir(directory);
    const victim = join(root, "not-there.txt");
    await plant(directory, ["new"], victim);
    seams.fixedRandom = FIXED;
    const store = createFileSolutionStore(directory);
    await store.put(entryOf()).catch(() => {});
    await expect(lstat(victim)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("an update of an entry: the same", async () => {
    const root = await scratch();
    const directory = join(root, "solutions");
    const store = createFileSolutionStore(directory);
    await store.put(entryOf());
    const victim = join(root, "victim.txt");
    await writeFile(victim, "precious", "utf8");
    await plant(directory, ["tmp"], victim);
    seams.fixedRandom = FIXED;
    await store
      .addPending(identity, {
        signature: "2".repeat(88) as never,
        lastValidBlockHeight: 9n,
      })
      .catch(() => {});
    expect(await readFile(victim, "utf8")).toBe("precious");
    // The entry itself is not changed by a failed update.
    const kept = await store.get(identity);
    expect(kept?.solution).toEqual(SOLUTION);
  });
});

describe("temporary names cannot be guessed from the process id, the time and a counter", () => {
  it("every temporary file is opened under a name with a long random part, never the same twice", async () => {
    const root = await scratch();
    const directory = join(root, "solutions");
    const store = createFileSolutionStore(directory);
    const before = Date.now();
    for (let i = 0; i < 60; i++) {
      const id = { ...identity, createdSlot: BigInt(i) };
      await store.put({ ...entryOf(), createdSlot: BigInt(i) });
      await store.addPending(id, { signature: "2".repeat(88) as never, lastValidBlockHeight: 9n });
      await store.clearPending(id, ["2".repeat(88) as never], 20n);
    }
    const after = Date.now();
    const temporary = seams.opened.filter((name) => !name.endsWith(".json"));
    // Per entry: the one that `put` links, and two for the updates.
    expect(temporary.length).toBeGreaterThanOrEqual(180);
    const suffixes = temporary.map((name) => {
      const found = /\.(?:new|tmp)-(\d+)-(.+)$/.exec(name);
      if (!found) throw new Error(`not a temporary name of the store: ${name}`);
      expect(Number(found[1])).toBe(process.pid);
      return found[2] as string;
    });
    for (const suffix of suffixes) {
      // At least 64 bits of hexadecimal, and not a time and a counter in decimal.
      expect(suffix).toMatch(/^[0-9a-f]{16,}$/);
    }
    expect(new Set(suffixes).size).toBe(suffixes.length);
    // The beginnings differ too: no counter or clock in the high digits.
    expect(new Set(suffixes.map((s) => s.slice(0, 8))).size).toBeGreaterThan(
      suffixes.length * 0.95,
    );
    // None is what a process id, the clock and a counter would have given.
    const guessable = new Set<string>();
    for (let t = before - 1_000; t <= after + 1_000; t++) {
      for (let counter = 0; counter < 3; counter++) guessable.add(`${t}-${counter}`);
    }
    for (const suffix of suffixes) expect(guessable.has(suffix)).toBe(false);
  });
});
