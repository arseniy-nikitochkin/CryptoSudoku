// The side-by-side landing of the writes of an upload (spec 7.5 "Proofs that are uploaded", 7.2):
// a transaction that did not land is resent unchanged every other look, one that shows as processed
// only is not landed, one that ran out of compute is signed again with a doubled limit and stops
// none of the others, an abort after the signatures ends the call before anything is sent, and the
// cap on the priority fee is reported.

import { describe, expect, it } from "vitest";
import type { Transport } from "../../src/index.ts";
import { AbortedError, type ProgressReport } from "../../src/index.ts";
import { rejectsWith } from "../support/svm/expect.ts";
import {
  cachedProver,
  createProofBounty,
  expectWin,
  type ProofSetup,
  proofSetup,
} from "../support/svm/proof.ts";
import {
  CHUNK_SEPARATE_PAYER,
  partsOf,
  programInstructions,
  reportsOf,
  sendsOf,
  writeOf,
} from "../support/svm/upload.ts";

const first = <T>(items: readonly T[]): T => {
  const item = items[0];
  if (item === undefined) throw new Error("empty");
  return item;
};

const offsetOf = (transaction: Parameters<typeof programInstructions>[0]) => {
  const [instruction] = programInstructions(transaction);
  return instruction?.name === "write_proof_upload" ? writeOf(instruction).offset : null;
};

type Call = { type: "send"; signature: string; first: boolean } | { type: "look" };

/** A transport over the spy's that logs sends and status looks and can fake the answers for a signature. */
function faking(s: ProofSetup, target: number) {
  const log: Call[] = [];
  const seen = new Set<string>();
  const faked = new Set<string>();
  const state = {
    /** What to answer for the faked signature: a status, or nothing. */
    answer: (_looks: number): "processed" | "exhausted" | null => null,
    looks: 0,
  };
  const inner = s.spy.transport;
  const transport: Transport = {
    ...inner,
    async sendTransaction(transaction, signature, options) {
      const isFirst = !seen.has(signature);
      seen.add(signature);
      log.push({ type: "send", signature, first: isFirst });
      // The first version of the target part never reaches the node.
      if (isFirst && offsetOf(transaction) === target && faked.size === 0) {
        faked.add(signature);
        return { preflight: "passed" };
      }
      if (faked.has(signature)) return { preflight: "passed" };
      return inner.sendTransaction(transaction, signature, options);
    },
    async getSignatureStatuses(signatures, options) {
      const answer = await inner.getSignatureStatuses(signatures, options);
      if (signatures.some((g) => faked.has(g))) {
        state.looks++;
        log.push({ type: "look" });
      }
      return {
        ...answer,
        statuses: answer.statuses.map((status, i) => {
          const signature = signatures[i];
          if (signature === undefined || !faked.has(signature)) return status;
          const what = state.answer(state.looks);
          if (what === null) return null;
          return {
            slot: answer.contextSlot,
            confirmationStatus: what === "processed" ? "processed" : "confirmed",
            err:
              what === "processed"
                ? null
                : {
                    raw: "ProgramFailedToComplete",
                    instructionIndex: 2,
                    customCode: null,
                    summary: "ProgramFailedToComplete",
                  },
          };
        }),
      };
    },
  };
  return { transport, log, state, faked };
}

async function runWith(s: ProofSetup, transport: Transport, reports: ProgressReport[]) {
  const created = await createProofBounty(s, { winners: 1 });
  const person = first(s.people);
  const client = s.world.client(person, {
    transport,
    config: { provers: [cachedProver(5).prover] },
  });
  const result = await client.sudokuBounty.solve(
    { bounty: created.bounty, solution: s.solution },
    { onProgress: (r) => reports.push(r) },
  );
  return { result, created };
}

describe("a write that did not land is resent unchanged, no sooner than two looks later", () => {
  it("between the first send and the first resend of a lost write there are at least three looks at the statuses, two rounds of waiting", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    // The last part: resends have room only once the queue is short.
    const fake = faking(s, ((await partsOf(s)) - 1) * CHUNK_SEPARATE_PAYER);
    fake.state.answer = () => null;
    const reports: ProgressReport[] = [];
    const { result } = await runWith(s, fake.transport, reports);
    expect(result.mode).toBe("proof");
    const [lost] = [...fake.faked];
    const sends = fake.log.filter((c) => c.type === "send" && c.signature === lost);
    expect(sends.length, "it was resent before it expired").toBeGreaterThan(1);
    const at = fake.log.indexOf(sends[0] as Call);
    const next = fake.log.indexOf(sends[1] as Call);
    const looks = fake.log.slice(at, next).filter((c) => c.type === "look").length;
    expect(looks).toBeGreaterThanOrEqual(3);
    // A resend is the same transaction: no new `signed` report for it.
    expect(reportsOf(reports, "signed").filter((r) => r.signature === lost)).toHaveLength(1);
  });
});

describe("a status that is processed only", () => {
  it("does not count as landed: the transaction is later found expired, and the part is signed again", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const fake = faking(s, 6 * CHUNK_SEPARATE_PAYER);
    fake.state.answer = (looks) => (looks <= 3 ? "processed" : null);
    const reports: ProgressReport[] = [];
    const { result, created } = await runWith(s, fake.transport, reports);
    expect(result.mode).toBe("proof");
    const [lost] = [...fake.faked];
    expect(reports.some((r) => r.type === "processed" && r.signature === lost)).toBe(true);
    expect(reports.some((r) => r.type === "confirmed" && r.signature === lost)).toBe(false);
    expect(reports.some((r) => r.type === "expired" && r.signature === lost)).toBe(true);
    const offset = 6 * CHUNK_SEPARATE_PAYER;
    const versions = sendsOf(s.spy.sends, "write_proof_upload").filter(
      (v) => writeOf(first(v.instructions)).offset === offset,
    );
    expect(versions.length + (fake.faked.size > 0 ? 1 : 0)).toBeGreaterThanOrEqual(2);
    expectWin(s, created, first(s.people).address);
  });
});

describe("a write that runs out of compute", () => {
  it("is signed again with twice the limit, stops none of the others, and the call succeeds", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const parts = await partsOf(s);
    const fake = faking(s, 6 * CHUNK_SEPARATE_PAYER);
    fake.state.answer = () => "exhausted";
    const reports: ProgressReport[] = [];
    const { result, created } = await runWith(s, fake.transport, reports);
    expect(result.mode).toBe("proof");
    const writes = reportsOf(reports, "signed").filter((r) => r.label === "write-proof-upload");
    // Every part was signed once, and the one that failed once more: nothing waited for it.
    expect(writes).toHaveLength(parts + 1);
    const [lost] = [...fake.faked];
    const firstSigning = writes.find((r) => r.signature === lost);
    const again = writes.filter((r) => r.signing === 2);
    expect(again).toHaveLength(1);
    expect(again[0]?.computeUnitLimit).toBe((firstSigning?.computeUnitLimit ?? 0) * 2);
    // The failure did not raise the price: a compute failure is not an expiry.
    expect(again[0]?.priceMicroLamports).toBe(firstSigning?.priceMicroLamports);
    expectWin(s, created, first(s.people).address);
  });
});

describe("an abort after the signatures", () => {
  it("ends the call with AbortedError and no write is sent", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const person = first(s.people);
    const controller = new AbortController();
    let asked = 0;
    const wallet = {
      address: person.address,
      async signTransactions(...args: Parameters<typeof person.signTransactions>) {
        const signed = await person.signTransactions(...args);
        // The second request is the round of the writes: the user gives up as it is signed.
        if (++asked === 2) controller.abort();
        return signed;
      },
    };
    const client = s.world.client(wallet, {
      transport: s.spy.transport,
      config: { provers: [cachedProver(5).prover] },
    });
    await rejectsWith(
      client.sudokuBounty.solve(
        { bounty: created.bounty, solution: s.solution },
        { signal: controller.signal },
      ),
      AbortedError,
    );
    expect(sendsOf(s.spy.sends, "write_proof_upload")).toHaveLength(0);
  });
});

describe("the cap on the priority fee", () => {
  it("is reported: `capped` is false at the default cap and true when the cap allows no priority fee", async () => {
    for (const [cap, expected] of [
      [undefined, false],
      [0n, true],
    ] as const) {
      const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
      const created = await createProofBounty(s, { winners: 1 });
      const reports: ProgressReport[] = [];
      await first(s.clients).sudokuBounty.solve(
        { bounty: created.bounty, solution: s.solution },
        {
          onProgress: (r) => reports.push(r),
          ...(cap === undefined ? {} : { maxPriorityFeeLamports: cap }),
        },
      );
      const writes = reportsOf(reports, "signed").filter((r) => r.label === "write-proof-upload");
      expect(writes.length).toBeGreaterThan(40);
      for (const r of writes) expect(r.capped, String(cap)).toBe(expected);
      if (expected) for (const r of writes) expect(r.priceMicroLamports).toBe(0n);
    }
  });
});
