// Landing a proof (spec 7.5 `solve` steps 3 and 4, 7.2 "Signing again"): a version that never
// lands is signed again with the same proof, the Bounty and the winner record are read again before
// each later signature, a version that landed unseen is found, `AlreadyWon` and `BountyFull` are
// told apart by who took the slot, and in every case the prize is paid exactly once. Also the
// progress reports, that nothing carries the solution, and the compute limit.

import type { Address } from "@solana/kit";
import { describe, expect, it } from "vitest";
import {
  InvalidStateError,
  type ProgressReport,
  ProverError,
  TransactionFailedError,
  WrongPhaseError,
} from "../../src/index.ts";
import { ASSET_KINDS } from "../support/svm/assets.ts";
import { SIDES } from "../support/svm/boards.ts";
import { rejectsWith } from "../support/svm/expect.ts";
import {
  api,
  cachedProver,
  createProofBounty,
  EXPIRY,
  expectWin,
  hex,
  PROOF_LENGTH,
  type ProofSetup,
  proofFor,
  proofSetup,
  recordAddress,
  type Spy,
  stubProver,
} from "../support/svm/proof.ts";
import { NOW, setClock } from "../support/svm/world.ts";

const first = <T>(items: readonly T[]): T => {
  const item = items[0];
  if (item === undefined) throw new Error("empty");
  return item;
};

/**
 * A win of person `index` that lands on the chain itself while a call of this test is in flight:
 * "another process", or another wallet. It is sent straight to the SVM, so that the blockhash of
 * the call's own transaction stays valid.
 */
async function winElsewhere(s: ProofSetup, index: number, bounty: Address) {
  const person = s.people[index];
  if (person === undefined) throw new Error("no such person");
  const client = s.world.client(person, { config: { provers: [cachedProver(s.scheme).prover] } });
  const built = await client.sudokuBounty.instructions.solve({ bounty, solution: s.solution });
  s.world.state.keepBlockhash = true;
  const sent = await s.world.sendRaw(s.world.relayer, built.instructions);
  s.world.state.keepBlockhash = false;
  if (!sent.ok) throw new Error(`the win from elsewhere failed: ${sent.error}`);
}

const signedOf = (reports: readonly ProgressReport[]) =>
  reports.flatMap((r) => (r.type === "signed" ? [r] : []));

/** Whether between two events of `events` there was a read that named every one of `addresses`. */
function readBetween(spy: Spy, from: number, to: number, addresses: readonly Address[]): boolean {
  const seen = new Set<Address>();
  for (const event of spy.events.slice(from, to)) {
    if (event.type === "read") for (const a of event.addresses) seen.add(a);
  }
  return addresses.every((a) => seen.has(a));
}

const indexOfSigned = (spy: Spy, n: number): number => {
  let seen = 0;
  for (const [i, event] of spy.events.entries()) {
    if (event.type === "progress" && event.report.type === "signed" && seen++ === n) return i;
  }
  return -1;
};

describe("a version that never lands is signed again with the same proof", () => {
  it("the second version carries the same proof, a higher price, and lands; the prover ran once and one prize is paid", async () => {
    const s = await proofSetup({ winners: 2 });
    const created = await createProofBounty(s);
    s.spy.onSend = (version) => (version === 0 ? "drop" : undefined);
    const result = await api(s, 0).solve(
      { bounty: created.bounty, solution: s.solution },
      { onProgress: s.spy.progress },
    );
    if (result.mode !== "proof") throw new Error("expected proof mode");
    expect(result.alreadyWon).toBe(false);
    expect(result.signatures).toHaveLength(2);
    expect(result.signature).toBe(result.signatures[1]);
    const versions = s.spy.versions();
    expect(versions).toHaveLength(2);
    expect(versions[0]?.proof).not.toBeNull();
    expect(hex(versions[0]?.proof as Uint8Array)).toBe(hex(versions[1]?.proof as Uint8Array));
    expect(versions[0]?.signature).not.toBe(versions[1]?.signature);
    expect(s.calls?.inputs).toHaveLength(1);
    const signed = signedOf(s.spy.reports);
    expect(signed).toHaveLength(2);
    expect(signed[1]?.priceMicroLamports).toBeGreaterThan(signed[0]?.priceMicroLamports ?? 0n);
    expect(s.spy.reports.map((r) => r.type)).toContain("expired");
    expectWin(s, created, first(s.people).address);
    await s.ledger.check("paid once");
  });

  it("it is signed again until the expiry, not three times at most: the fifth version lands, all with one proof", async () => {
    const s = await proofSetup({ winners: 2 });
    const created = await createProofBounty(s);
    s.spy.onSend = (version) => (version < 4 ? "drop" : undefined);
    const result = await api(s, 0).solve(
      { bounty: created.bounty, solution: s.solution },
      { onProgress: s.spy.progress },
    );
    if (result.mode !== "proof") throw new Error("expected proof mode");
    expect(result.signatures).toHaveLength(5);
    const versions = s.spy.versions();
    expect(versions).toHaveLength(5);
    for (const v of versions)
      expect(hex(v.proof as Uint8Array)).toBe(hex(first(versions).proof as Uint8Array));
    expect(new Set(versions.map((v) => v.signature)).size).toBe(5);
    expect(s.calls?.inputs).toHaveLength(1);
    // The price never goes down from one version to the next.
    const prices = signedOf(s.spy.reports).map((r) => r.priceMicroLamports);
    for (let i = 1; i < prices.length; i++) {
      expect(prices[i] as bigint).toBeGreaterThanOrEqual(prices[i - 1] as bigint);
    }
    expect((prices.at(-1) as bigint) > (prices[0] as bigint)).toBe(true);
    expectWin(s, created, first(s.people).address);
    await s.ledger.check("paid once");
  });

  it("before each later signature the Bounty and the winner record are read again, and not before the first", async () => {
    const s = await proofSetup({ winners: 2 });
    const created = await createProofBounty(s);
    const record = await recordAddress(created.bounty, first(s.people).address);
    s.spy.onSend = (version) => (version < 2 ? "drop" : undefined);
    await api(s, 0).solve(
      { bounty: created.bounty, solution: s.solution },
      { onProgress: s.spy.progress },
    );
    expect(signedOf(s.spy.reports)).toHaveLength(3);
    for (const n of [1, 2]) {
      const before = indexOfSigned(s.spy, n - 1);
      const at = indexOfSigned(s.spy, n);
      expect(
        readBetween(s.spy, before, at, [created.bounty, record]),
        `a read of the Bounty and the record before signature ${n + 1}`,
      ).toBe(true);
    }
  });

  it("a version expired by the clock: when the expiry has passed nothing is signed again, and the call ends with BountyExpired", async () => {
    const s = await proofSetup({ winners: 2 });
    const created = await createProofBounty(s);
    s.spy.onSend = (version) => {
      if (version > 0) return undefined;
      setClock(s.world.svm, s.world.svm.getClock().slot + 5n, BigInt(EXPIRY) + 5n);
      return "drop";
    };
    const e = await rejectsWith(
      api(s, 0).solve(
        { bounty: created.bounty, solution: s.solution },
        { onProgress: s.spy.progress },
      ),
      WrongPhaseError,
    );
    expect(e.programError).toBe("BountyExpired");
    expect(s.spy.versions()).toHaveLength(1);
    expect(s.spy.reports.at(-1)).toMatchObject({ type: "outcome", outcome: "failed" });
    await s.ledger.check("nothing was paid");
  });
});

describe("a version that landed without being seen", () => {
  it("the re-read finds the win: the call succeeds, names no signature of its own, sends nothing more, and the prize is paid once", async () => {
    const s = await proofSetup({ winners: 2 });
    const created = await createProofBounty(s);
    s.spy.onSend = (version) => (version === 0 ? "hide" : undefined);
    const result = await api(s, 0).solve(
      { bounty: created.bounty, solution: s.solution },
      { onProgress: s.spy.progress },
    );
    if (result.mode !== "proof") throw new Error("expected proof mode");
    expect(result.alreadyWon).toBe(true);
    expect(result.signature).toBeNull();
    expect(result.slot).toBeNull();
    expect(result.feeLamports).toBe(0n);
    expect(result.signatures).toHaveLength(1);
    expect(result.signatures[0]).toBe(first(s.spy.versions()).signature);
    expect(s.spy.versions()).toHaveLength(1);
    expect(s.calls?.inputs).toHaveLength(1);
    expect(s.spy.reports.at(-1)).toMatchObject({ type: "outcome", outcome: "not-sent" });
    expectWin(s, created, first(s.people).address);
    await s.ledger.check("paid exactly once");
    const status = await s.reader.sudokuBounty.getStatus(created.bounty);
    expect(status.winnersLen).toBe(1);
  });
});

describe("the wallet's own win from elsewhere takes the slot while a version is in flight", () => {
  for (const winners of [1, 2]) {
    it(`${winners} winner${winners === 1 ? "" : "s"}: the program answers ${winners === 1 ? "BountyFull" : "AlreadyWon"}, the re-read finds the win, and the call succeeds with one prize paid`, async () => {
      const s = await proofSetup({ winners });
      const created = await createProofBounty(s, { winners });
      s.spy.onSend = async (version) => {
        if (version !== 0) return undefined;
        // The same wallet wins through another client, between this call's read and its landing.
        await winElsewhere(s, 0, created.bounty);
        return undefined;
      };
      const result = await api(s, 0).solve(
        { bounty: created.bounty, solution: s.solution },
        { onProgress: s.spy.progress },
      );
      if (result.mode !== "proof") throw new Error("expected proof mode");
      expect(result.alreadyWon).toBe(true);
      expect(result.signature).toBeNull();
      expect(result.feeLamports).toBe(0n);
      // The landed failure is what the program said: the order of its checks.
      const failed = s.spy.reports.find((r) => r.type === "failed");
      expect(failed).toMatchObject({
        type: "failed",
        landed: true,
        stage: "execution",
        error: { customCode: winners === 1 ? 6034 : 6035 },
      });
      expectWin(s, created, first(s.people).address);
      await s.ledger.check("paid exactly once");
    });
  }
});

describe("another wallet takes the last slot", () => {
  it("while a version is in flight: BountyFull is the call's error, nothing is paid to this wallet, the other wallet is paid once", async () => {
    const s = await proofSetup({ winners: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    s.spy.onSend = async (version) => {
      if (version !== 0) return undefined;
      await winElsewhere(s, 1, created.bounty);
      return undefined;
    };
    const e = await rejectsWith(
      api(s, 0).solve(
        { bounty: created.bounty, solution: s.solution },
        { onProgress: s.spy.progress },
      ),
      TransactionFailedError,
    );
    expect(e.programError).toEqual({ name: "BountyFull", code: 6034 });
    expect(s.spy.versions()).toHaveLength(1);
    expectWin(s, created, s.people[1]?.address as Address);
    await s.ledger.check("the other wallet was paid, this one was not");
    expect(s.world.exists(await recordAddress(created.bounty, first(s.people).address))).toBe(
      false,
    );
    expect(s.spy.reports.at(-1)).toMatchObject({ type: "outcome", outcome: "failed" });
  });

  it("while a version is dropped: the re-read before the next signature ends the call with bounty-full, and nothing more is sent", async () => {
    const s = await proofSetup({ winners: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    s.spy.onSend = async (version) => {
      if (version !== 0) return undefined;
      await winElsewhere(s, 1, created.bounty);
      return "drop";
    };
    const e = await rejectsWith(
      api(s, 0).solve(
        { bounty: created.bounty, solution: s.solution },
        { onProgress: s.spy.progress },
      ),
      InvalidStateError,
    );
    expect(e.reason).toBe("bounty-full");
    expect(e.programError).toBe("BountyFull");
    expect(s.spy.versions()).toHaveLength(1);
    expectWin(s, created, s.people[1]?.address as Address);
    await s.ledger.check("only the other wallet was paid");
  });

  it("the bounty closed and its address is gone while a version is dropped: the call ends with a typed error and sends nothing more", async () => {
    const s = await proofSetup({ winners: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    s.spy.onSend = async (version) => {
      if (version !== 0) return undefined;
      await winElsewhere(s, 1, created.bounty);
      await s.creatorClient.sudokuBounty.closeBounty({ bounty: created.bounty });
      return "drop";
    };
    const e = await rejectsWith(
      api(s, 0).solve({ bounty: created.bounty, solution: s.solution }),
      Error,
    );
    expect((e as { kind?: string }).kind).toBe("invalid-account");
    expect(s.spy.versions()).toHaveLength(1);
  });
});

describe("progress reports", () => {
  it("proving, then proved, then the transaction's stages, then the outcome; the prover runs once even when a second version is signed", async () => {
    const s = await proofSetup({ winners: 2 });
    const created = await createProofBounty(s);
    s.spy.onSend = (version) => (version === 0 ? "drop" : undefined);
    const result = await api(s, 0).solve(
      { bounty: created.bounty, solution: s.solution },
      { onProgress: s.spy.progress },
    );
    const types = s.spy.reports.map((r) => r.type);
    expect(types.filter((t) => t === "proving")).toHaveLength(1);
    expect(types.filter((t) => t === "proved")).toHaveLength(1);
    expect(types.indexOf("proving")).toBe(0);
    expect(types.indexOf("proved")).toBe(1);
    expect(types.indexOf("signed")).toBeGreaterThan(types.indexOf("proved"));
    expect(types.at(-1)).toBe("outcome");
    expect(types.indexOf("confirmed")).toBeGreaterThan(types.lastIndexOf("signed"));
    const proving = s.spy.reports[0];
    const proved = s.spy.reports[1];
    expect(proving).toMatchObject({ type: "proving", action: "solve", scheme: 1, boxSide: 2 });
    expect(proved).toMatchObject({
      type: "proved",
      action: "solve",
      scheme: 1,
      boxSide: 2,
      proofBytes: PROOF_LENGTH,
    });
    if (proved?.type !== "proved" || result.mode !== "proof") throw new Error("unreachable");
    expect(proved.provingMs).toBe(result.provingMs);
    expect(Number.isFinite(proved.provingMs) && proved.provingMs >= 0).toBe(true);
    expect(s.spy.reports.at(-1)).toMatchObject({
      type: "outcome",
      action: "solve",
      outcome: "landed",
      signatures: result.signatures,
    });
  });

  it("the time proving took is measured around the prover, not around the call", async () => {
    const delay = 120;
    const base = await proofSetup({ solvers: 1 });
    const proof = await proofFor(1, {
      boxSide: 2,
      givens: base.givens,
      solution: base.solution,
      wallet: first(base.people).address,
    });
    const stub = stubProver(1, async () => {
      await new Promise((resolve) => setTimeout(resolve, delay));
      return new Uint8Array(proof);
    });
    const s = await proofSetup({ solvers: 1, prover: stub.prover });
    const created = await createProofBounty(s, { winners: 1 });
    const result = await api(s, 0).solve({
      bounty: created.bounty,
      solution: s.solution,
    });
    if (result.mode !== "proof") throw new Error("expected proof mode");
    expect(result.provingMs).toBeGreaterThanOrEqual(delay - 20);
    expect(result.provingMs).toBeLessThan(delay * 20);
  });
});

describe("nothing carries the solution or the witness", () => {
  const encodings = (bytes: Uint8Array): string[] => [
    hex(bytes),
    Buffer.from(bytes).toString("base64"),
    Buffer.from(bytes).toString("base64url"),
    Array.from(bytes).join(","),
    Array.from(bytes).join(" "),
    Array.from(bytes).join(""),
    Array.from(bytes, (b) => b.toString(16)).join(","),
  ];
  const text = (value: unknown): string =>
    JSON.stringify(value, (_, v: unknown) => {
      if (typeof v === "bigint") return v.toString();
      if (v instanceof Uint8Array) return Array.from(v);
      if (v instanceof Error) {
        return { ...v, name: v.name, message: v.message, stack: v.stack, cause: v.cause };
      }
      return v;
    }) ?? "";

  function contains(haystack: Uint8Array, needle: Uint8Array): boolean {
    outer: for (let i = 0; i + needle.length <= haystack.length; i++) {
      for (let j = 0; j < needle.length; j++) if (haystack[i + j] !== needle[j]) continue outer;
      return true;
    }
    return false;
  }

  /** Runs `act` with the console and the process output captured; returns what was written. */
  async function captured(
    act: () => Promise<unknown>,
  ): Promise<{ output: string; error: unknown }> {
    const lines: string[] = [];
    const methods = ["log", "info", "warn", "error", "debug", "trace"] as const;
    const saved = methods.map((m) => console[m]);
    for (const m of methods) console[m] = (...args: unknown[]) => void lines.push(text(args));
    const out = process.stdout.write.bind(process.stdout);
    const err = process.stderr.write.bind(process.stderr);
    process.stdout.write = ((chunk: unknown) => {
      lines.push(String(chunk));
      return true;
    }) as never;
    process.stderr.write = ((chunk: unknown) => {
      lines.push(String(chunk));
      return true;
    }) as never;
    let error: unknown = null;
    try {
      await act();
    } catch (caught) {
      error = caught;
    } finally {
      methods.forEach((m, i) => {
        console[m] = saved[i] as never;
      });
      process.stdout.write = out;
      process.stderr.write = err;
    }
    return { output: lines.join("\n"), error };
  }

  /** The solution in none of its encodings, with every space and line break ignored on both sides. */
  function expectNoLeak(s: ProofSetup, produced: string, label: string) {
    const squeezed = produced.replace(/\s+/g, "");
    for (const needle of encodings(s.solution)) {
      const wanted = needle.replace(/\s+/g, "");
      expect(squeezed.includes(wanted), `${label}: ${wanted.slice(0, 24)}`).toBe(false);
    }
  }

  const cases: [string, (s: ProofSetup, bounty: Address) => Promise<unknown>][] = [
    [
      "a win",
      (s, bounty) =>
        api(s, 0).solve({ bounty, solution: s.solution }, { onProgress: s.spy.progress }),
    ],
    [
      "a prover that fails",
      async (s, bounty) => {
        const failing = stubProver(1, () => {
          throw new Error("no luck");
        });
        const client = s.world.client(first(s.people), {
          transport: s.spy.transport,
          store: first(s.stores),
          config: { provers: [failing.prover] },
        });
        return client.sudokuBounty.solve(
          { bounty, solution: s.solution },
          { onProgress: s.spy.progress },
        );
      },
    ],
    [
      "a wrong solution",
      (s, bounty) =>
        api(s, 0).solve(
          { bounty, solution: Uint8Array.from(s.solution, (v, i) => (i === 0 ? v + 1 : v)) },
          { onProgress: s.spy.progress },
        ),
    ],
    [
      "a proof the program refuses",
      async (s, bounty) => {
        const refused = stubProver(1, () => new Uint8Array(PROOF_LENGTH));
        const client = s.world.client(first(s.people), {
          transport: s.spy.transport,
          store: first(s.stores),
          config: { provers: [refused.prover] },
        });
        return client.sudokuBounty.solve(
          { bounty, solution: s.solution },
          { onProgress: s.spy.progress },
        );
      },
    ],
  ];

  for (const [label, act] of cases) {
    it(`${label}: no report, error, log, stored value or transaction holds the solution`, async () => {
      const s = await proofSetup({ winners: 2 });
      const created = await createProofBounty(s);
      const { output, error } = await captured(() => act(s, created.bounty));
      expectNoLeak(s, output, "output");
      expectNoLeak(s, text(s.spy.reports), "reports");
      if (error !== null) expectNoLeak(s, text(error), "error");
      // Nothing was written to the solution store, and the store holds nothing.
      for (const store of s.stores) {
        expect(store.calls.filter((c) => c !== "get" && c !== "list")).toEqual([]);
        expect(await store.list()).toEqual([]);
      }
      // The bytes of every transaction that was sent: the solution is not in them.
      for (const send of s.spy.sends) {
        expect(contains(new Uint8Array(send.transaction.messageBytes), s.solution)).toBe(false);
      }
    });
  }

  it("the proof carries no solution either: the bytes of the proof the prover gave are what the transaction holds", async () => {
    const s = await proofSetup({ winners: 2 });
    const created = await createProofBounty(s);
    await api(s, 0).solve({ bounty: created.bounty, solution: s.solution });
    const proof = first(s.spy.versions()).proof as Uint8Array;
    expect(proof).toHaveLength(PROOF_LENGTH);
    expect(contains(proof, s.solution)).toBe(false);
    const stored = new Uint8Array(s.world.dataOf(created.bounty));
    expect(contains(stored, s.solution)).toBe(false);
    expect(
      contains(
        new Uint8Array(
          s.world.dataOf(await recordAddress(created.bounty, first(s.people).address)),
        ),
        s.solution,
      ),
    ).toBe(false);
  });

  it("the instruction-level solve builds a transaction without the solution", async () => {
    const s = await proofSetup({ winners: 2 });
    const created = await createProofBounty(s);
    const built = await api(s, 0).instructions.solve({
      bounty: created.bounty,
      solution: s.solution,
    });
    expect(built.mode).toBe("proof");
    const encoded = text(built);
    for (const needle of encodings(s.solution)) expect(encoded.includes(needle)).toBe(false);
  });
});

describe("the compute limit: at least what is consumed and at most about 25% above it", () => {
  async function run(kind: (typeof ASSET_KINDS)[number], side: 2 | 3 | 4, ata: boolean) {
    const s = await proofSetup({ kind, side, winners: 2, solvers: 1 });
    const created = await createProofBounty(s);
    if (ata && !s.asset.isSol) await s.asset.fund(first(s.people).address, 1n);
    await api(s, 0).solve(
      { bounty: created.bounty, solution: s.solution },
      { onProgress: s.spy.progress },
    );
    const sign = signedOf(s.spy.reports).at(-1);
    const done = s.spy.reports.find((r) => r.type === "confirmed");
    if (
      sign === undefined ||
      done?.type !== "confirmed" ||
      done.computeUnitsConsumed === undefined
    ) {
      throw new Error("no compute figures");
    }
    const send = s.world.sent.at(-1);
    return {
      limit: sign.computeUnitLimit,
      used: Number(done.computeUnitsConsumed),
      size: send?.size ?? 0,
    };
  }

  const cases: [(typeof ASSET_KINDS)[number], 2 | 3 | 4, boolean][] = [];
  for (const kind of ASSET_KINDS) {
    for (const side of SIDES.filter((x) => x !== 4)) {
      cases.push([kind, side, false]);
      if (kind !== "sol") cases.push([kind, side, true]);
    }
  }
  cases.push(["sol", 4, false], ["t22ext", 4, false]);
  for (const [kind, side, ata] of cases) {
    const label = `${kind} ${side * side}x${side * side}${kind === "sol" ? "" : ata ? " with the token account" : " creating the token account"}`;
    it(`${label}: 1.05 x used <= limit <= 1.25 x used, and the transaction fits 1,232 bytes`, async () => {
      const { limit, used, size } = await run(kind, side, ata);
      expect(used, "consumed").toBeGreaterThan(0);
      expect(limit, "the limit covers what was consumed").toBeGreaterThanOrEqual(used);
      // Spec 7.5: the limit is the measured cost plus 10%, so a margin must remain over the use.
      expect(limit, `limit ${limit} keeps a margin over used ${used}`).toBeGreaterThanOrEqual(
        Math.ceil(used * 1.05),
      );
      expect(limit, `limit ${limit} against used ${used}`).toBeLessThanOrEqual(
        Math.ceil(used * 1.25),
      );
      expect(size).toBeGreaterThan(0);
      expect(size).toBeLessThanOrEqual(1_232);
    }, 180_000);
  }
});

void NOW;
void ProverError;
