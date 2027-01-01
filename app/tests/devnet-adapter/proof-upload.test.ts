// @vitest-environment node
/**
 * A proof that is uploaded, on the devnet gateway (spec 7.5, 8, 15.10, 15.17), through the
 * TypeScript SDK with the real Plonky3 prover, against the devnet build of the real program on
 * LiteSVM: the chunk events and the `upload-proof` step, which transactions decide an outcome, what
 * a run that ended without a win says of its upload (`upload`, `submitSent`), the reuse of a left
 * upload, and closing one from "My submissions".
 *
 * - Only the transaction that submits the proof can win. Signatures of the opening, the writes and
 *   the close move bytes: an action that ends while they are in flight is stopped or has lost its
 *   network, and is no unknown win.
 * - When the submitting transaction was signed and it is not known whether it landed, the outcome is
 *   unknown and carries its signature alone.
 */

import { getCompiledTransactionMessageDecoder, type Transaction } from "@solana/kit";
import type { SolutionProver } from "@sudoku-bounty/sdk";
import { plonky3Stark } from "@sudoku-bounty/sdk/provers/plonky3";
import { describe, expect, it } from "vitest";
import { findProofUploadAddress } from "../../src/chain/addresses.ts";
import { ChainError } from "../../src/chain/errors.ts";
import type { ChainEvent } from "../../src/chain/events.ts";
import {
  createActivityState,
  foldActivity,
  selectOperations,
} from "../../src/features/activity/model.ts";
import { describeError } from "../../src/features/bounty/errors.ts";
import {
  adapterWorld,
  createInput,
  PROGRAM_ID,
  rejection,
  setupAdapterEnv,
  solved,
  trace,
} from "../helpers/adapter/world.ts";

setupAdapterEnv();

const SOLUTION = solved(2);
const WRITE = 13;
const SUBMIT = [15, 16];

/** What a sent transaction is, from the discriminator of its instruction of the program. */
function kindOf(transaction: Transaction): "resize" | "write" | "close" | "submit" | "other" {
  const message = getCompiledTransactionMessageDecoder().decode(
    transaction.messageBytes,
  ) as unknown as {
    staticAccounts: readonly string[];
    instructions: readonly { programAddressIndex: number; data?: Uint8Array }[];
  };
  for (const ix of message.instructions) {
    if (message.staticAccounts[ix.programAddressIndex] !== PROGRAM_ID) continue;
    const d = ix.data?.[0];
    if (d === 12) return "resize";
    if (d === WRITE) return "write";
    if (d === 14) return "close";
    if (d !== undefined && SUBMIT.includes(d)) return "submit";
  }
  return "other";
}

/** A prover that makes its proof once: a later run has the bytes the left upload holds. */
function sameProof(real: SolutionProver): SolutionProver {
  let made: Promise<Awaited<ReturnType<SolutionProver["prove"]>>> | null = null;
  return {
    scheme: real.scheme,
    supports: (s) => real.supports(s),
    prove: (input) => {
      made ??= real.prove(input);
      return made;
    },
  };
}

async function arrange() {
  const w = await adapterWorld({ build: "devnet" });
  const prover = sameProof(plonky3Stark({ worker: false }));
  const gw = w.gateway({ provers: [prover] });
  const t = trace(gw);
  const creator = await w.actor("creator");
  const solver = await w.actor("solver");
  const created = await gw.createBounty(
    createInput({
      prize: { asset: "SOL", perWinner: 100_000_000n },
      winners: 2,
      schedule: { expiresIn: 7_200 },
      mode: "proof",
      scheme: 5,
    }),
    { signer: creator.signer },
  );
  return { w, gw, t, creator, solver, bounty: created.bounty };
}

const chunks = (t: { events: readonly ChainEvent[] }) => t.events.filter((e) => e.type === "chunk");

describe("a whole run on devnet", () => {
  it("opens, writes every part, submits and closes: chunk events for each part, the upload step, and the winner paid", async () => {
    const { w, gw, t, solver, bounty } = await arrange();
    const result = await gw.proveAndSubmit(
      { bounty, solution: SOLUTION },
      { signer: solver.signer },
    );
    expect(result).toMatchObject({ scheme: 5, alreadyWon: false, stub: false, simulated: false });
    expect(result.proofBytes).toBeGreaterThanOrEqual(24_212);
    expect(result.proofBytes).toBeLessThanOrEqual(48_660);
    const parts = Math.ceil(result.proofBytes / 967);
    // One opening, one write for each part, one transaction that checks and closes.
    expect(result.transactions).toBe(parts + 2);
    const kinds = w.net.sent.map((s) => kindOf(s.transaction));
    expect(kinds.filter((k) => k === "resize")).toHaveLength(1);
    expect(kinds.filter((k) => k === "write")).toHaveLength(parts);
    expect(kinds.filter((k) => k === "submit")).toHaveLength(1);
    // The transaction that checks the proof is the last one sent, and it used well under 1.4 million.
    expect(kinds.at(-1)).toBe("submit");
    expect(result.computeUnits).toBeGreaterThan(400_000);
    expect(result.computeUnits).toBeLessThan(1_400_000);
    // The step and the chunk events.
    const step = t.events.find((e) => e.type === "step.started" && e.step === "upload-proof");
    expect(step?.type === "step.started" && step.detail).toMatchObject({
      chunks: parts,
      bytes: result.proofBytes,
    });
    expect(
      t.events.some((e) => e.type === "step.finished" && e.step === "upload-proof" && e.ok),
    ).toBe(true);
    for (let i = 0; i < parts; i++) {
      const own = chunks(t).filter((e) => e.index === i);
      const stages = own.map((e) => e.stage);
      expect(stages.at(-1), `part ${i}`).toBe("confirmed");
      expect(stages, `part ${i}`).toContain("sending");
      for (const e of own) {
        expect(e.total).toBe(parts);
        // A part that was not yet seen is queued with its real place, not 0 and 0.
        expect(e.offset).toBe(i * 967);
        expect(e.bytes).toBe(Math.min(967, result.proofBytes - i * 967));
      }
    }
    expect(await gw.listProofUploads(solver.address)).toEqual([]);
    const view = await gw.getBounty(bounty);
    expect(view?.winners.map((x) => [x.solver, x.paid])).toEqual([[solver.address, true]]);
    t.stop();
    w.dispose();
  }, 120_000);
});

/** The node refuses every transaction from the `nth` write on, until `heal()`. */
function cutAtWrite(w: Awaited<ReturnType<typeof arrange>>["w"], nth: number) {
  let writes = 0;
  w.net.beforeSend(async (_signature, transaction) => {
    if (kindOf(transaction) === "write") writes++;
    if (writes >= nth) throw new Error("the node is down");
  });
  return () => w.net.beforeSend(null);
}

describe("which signatures decide an outcome", () => {
  it("a run that ends while parts are being written has no unknown win: no submission was signed, and the upload is left", async () => {
    const { w, gw, t, solver, bounty } = await arrange();
    cutAtWrite(w, 5);
    const error = await rejection(
      gw.proveAndSubmit({ bounty, solution: SOLUTION }, { signer: solver.signer }),
    );
    expect(error).toBeInstanceOf(ChainError);
    const detail = (error as ChainError).detail;
    expect(detail.kind).not.toBe("outcome-unknown");
    expect(detail.upload).toBe("left");
    expect(detail.submitSent).toBeUndefined();
    expect(describeError(error).summary).toContain("The proof was not submitted.");
    expect(w.net.sent.some((s) => kindOf(s.transaction) === "submit")).toBe(false);
    const finished = t.events.findLast((e) => e.type === "operation.finished");
    expect(finished?.type === "operation.finished" && finished.outcome).not.toBe("unknown");
    // What had been written stays until it is closed.
    expect(await gw.listProofUploads(solver.address)).toHaveLength(1);
    t.stop();
    w.dispose();
  }, 180_000);

  it("a run whose submission was signed and sent, and not known to have landed, is unknown, with that one signature", async () => {
    const { w, gw, t, solver, bounty } = await arrange();
    // The node takes the submission, it never reaches the chain, and then no read is answered.
    w.net.dropSendsWhen((_s, tx) => kindOf(tx) === "submit");
    w.net.beforeSend(async (_signature, tx) => {
      if (kindOf(tx) === "submit")
        w.net.fail(
          ["getSignatureStatuses", "getClock", "getAccount", "getAccounts"],
          () => new Error("503"),
        );
    });
    const error = await rejection(
      gw.proveAndSubmit({ bounty, solution: SOLUTION }, { signer: solver.signer }),
    );
    expect(error).toBeInstanceOf(ChainError);
    const detail = (error as ChainError).detail;
    expect(detail.kind).toBe("outcome-unknown");
    if (detail.kind !== "outcome-unknown") throw new Error("unreachable");
    // The signatures of the opening and of the parts do not count: only the submission could win.
    expect(detail.signatures).toHaveLength(1);
    const submitted = w.net.sent.filter((s) => kindOf(s.transaction) === "submit");
    expect(submitted.map((s) => s.signature)).toEqual(detail.signatures);
    expect(detail.upload).toBe("left");
    expect(detail.submitSent).toBe(true);
    expect(describeError(error).summary).not.toContain("The proof was not submitted.");
    const finished = t.events.findLast((e) => e.type === "operation.finished");
    expect(finished?.type === "operation.finished" && finished.outcome).toBe("unknown");
    t.stop();
    w.dispose();
  }, 180_000);
});

describe("a part without an answer", () => {
  it("is no unknown win: the run ends by the network, with the proof not submitted and the upload left", async () => {
    const { w, gw, t, solver, bounty } = await arrange();
    // Parts from the fifth on reach the node and never the chain, and then no read is answered.
    let writes = 0;
    w.net.dropSendsWhen((_s, tx) => kindOf(tx) === "write" && ++writes >= 5);
    w.net.beforeSend(async (_signature, tx) => {
      if (kindOf(tx) === "write" && writes >= 5)
        w.net.fail(
          ["getSignatureStatuses", "getClock", "getAccount", "getAccounts"],
          () => new Error("503"),
        );
    });
    const error = await rejection(
      gw.proveAndSubmit({ bounty, solution: SOLUTION }, { signer: solver.signer }),
    );
    expect(error).toBeInstanceOf(ChainError);
    const detail = (error as ChainError).detail;
    expect(detail.kind).toBe("network");
    expect(detail.upload).toBe("left");
    expect(detail.submitSent).toBeUndefined();
    expect(describeError(error).summary).toContain("The proof was not submitted.");
    const finished = t.events.findLast((e) => e.type === "operation.finished");
    expect(finished?.type === "operation.finished" && finished.outcome).toBe("failed");
    t.stop();
    w.dispose();
  }, 180_000);

  it("is a stop when the action was stopped: cancelled, with the proof not submitted and the upload left", async () => {
    const { w, gw, t, solver, bounty } = await arrange();
    let writes = 0;
    w.net.dropSendsWhen((_s, tx) => kindOf(tx) === "write" && ++writes >= 5);
    w.net.beforeSend(async (_signature, tx) => {
      if (kindOf(tx) === "write" && writes >= 5) {
        w.net.fail(
          ["getSignatureStatuses", "getClock", "getAccount", "getAccounts"],
          () => new Error("503"),
        );
        // The page goes away while the part has no answer.
        setTimeout(() => gw.dispose(), 0);
      }
    });
    const error = await rejection(
      gw.proveAndSubmit({ bounty, solution: SOLUTION }, { signer: solver.signer }),
    );
    expect(error).toBeInstanceOf(ChainError);
    const detail = (error as ChainError).detail;
    expect(detail.kind).toBe("cancelled");
    expect(detail.upload).toBe("left");
    expect(detail.submitSent).toBeUndefined();
    const finished = t.events.findLast((e) => e.type === "operation.finished");
    expect(finished?.type === "operation.finished" && finished.outcome).toBe("cancelled");
    t.stop();
    w.dispose();
  }, 180_000);

  it("whose transaction expired is queued again, and written under a new signature", async () => {
    const { w, gw, t, solver, bounty } = await arrange();
    let first: string | null = null;
    w.net.dropSendsWhen((signature, tx) => {
      if (kindOf(tx) !== "write") return false;
      first ??= signature;
      return signature === first;
    });
    const result = await gw.proveAndSubmit(
      { bounty, solution: SOLUTION },
      { signer: solver.signer },
    );
    expect(result.alreadyWon).toBe(false);
    expect(t.events.some((e) => e.type === "tx.expired")).toBe(true);
    const expired = t.events.find((e) => e.type === "tx.expired");
    const part = chunks(t).find(
      (e) => e.txId === (expired?.type === "tx.expired" ? expired.txId : ""),
    );
    expect(part).toBeDefined();
    const stages = chunks(t)
      .filter((e) => e.index === part?.index)
      .map((e) => e.stage);
    // Sent, found expired, queued again, sent again, confirmed.
    const firstSending = stages.indexOf("sending");
    const queued = stages.indexOf("queued", firstSending);
    expect(queued).toBeGreaterThan(firstSending);
    expect(stages.indexOf("sending", queued)).toBeGreaterThan(queued);
    expect(stages.at(-1)).toBe("confirmed");
    t.stop();
    w.dispose();
  }, 180_000);

  it("an upload that holds every part is reported as left when the next run's submission is lost too", async () => {
    const { w, gw, solver, bounty } = await arrange();
    const loseSubmission = () => {
      // The node takes the submission, it never reaches the chain, and no read is answered.
      w.net.dropSendsWhen((_s, tx) => kindOf(tx) === "submit");
      w.net.beforeSend(async (_signature, tx) => {
        if (kindOf(tx) === "submit")
          w.net.fail(
            ["getSignatureStatuses", "getClock", "getAccount", "getAccounts"],
            () => new Error("503"),
          );
      });
    };
    loseSubmission();
    await rejection(gw.proveAndSubmit({ bounty, solution: SOLUTION }, { signer: solver.signer }));
    w.net.healAll();
    w.net.dropSendsWhen(null);
    w.net.beforeSend(null);
    expect(await gw.listProofUploads(solver.address)).toHaveLength(1);
    // The second run has no part to write.
    const before = w.net.sent.length;
    loseSubmission();
    const error = await rejection(
      gw.proveAndSubmit({ bounty, solution: SOLUTION }, { signer: solver.signer }),
    );
    const kinds = w.net.sent.slice(before).map((s) => kindOf(s.transaction));
    expect(kinds).toEqual(["submit"]);
    expect(error).toBeInstanceOf(ChainError);
    const detail = (error as ChainError).detail;
    expect(detail.kind).toBe("outcome-unknown");
    expect(detail.upload).toBe("left");
    expect(detail.submitSent).toBe(true);
    w.dispose();
  }, 180_000);
});

describe("a submission that landed as a refusal (spec 7.5)", () => {
  /** Runs `change` just before the run's first submission is sent. */
  function beforeFirstSubmit(
    w: Awaited<ReturnType<typeof arrange>>["w"],
    change: () => Promise<void> | void,
  ) {
    let done = false;
    w.net.beforeSend(async (_signature, tx) => {
      if (done || kindOf(tx) !== "submit") return;
      done = true;
      await change();
    });
  }

  it("another client closed the upload: the error that ended the run stays (not an expiry), the upload is not written again, and the deposit is not claimed back", async () => {
    const { w, gw, solver, bounty } = await arrange();
    const { address } = await findProofUploadAddress(bounty, solver.address, PROGRAM_ID);
    beforeFirstSubmit(w, () => w.base.remove(address));
    const error = await rejection(
      gw.proveAndSubmit({ bounty, solution: SOLUTION }, { signer: solver.signer }),
    );
    expect(error).toBeInstanceOf(ChainError);
    const detail = (error as ChainError).detail;
    expect(detail.kind).not.toBe("expired");
    expect(detail.kind).not.toBe("outcome-unknown");
    expect(detail.submitSent).toBe(true);
    expect(w.net.sent.filter((s) => kindOf(s.transaction) === "submit")).toHaveLength(1);
    expect(w.net.sent.filter((s) => kindOf(s.transaction) === "close")).toHaveLength(0);
    w.dispose();
  }, 180_000);

  it("the last prize went to another wallet: the run ends saying the bounty is full, with its upload closed", async () => {
    const w = await adapterWorld({ build: "devnet" });
    const gw = w.gateway({ provers: [sameProof(plonky3Stark({ worker: false }))] });
    const other = w.gateway({ provers: [plonky3Stark({ worker: false })] });
    const creator = await w.actor("creator");
    const solver = await w.actor("solver");
    const rival = await w.actor("rival");
    const created = await gw.createBounty(
      createInput({
        prize: { asset: "SOL", perWinner: 100_000_000n },
        winners: 1,
        schedule: { expiresIn: 7_200 },
        mode: "proof",
        scheme: 5,
      }),
      { signer: creator.signer },
    );
    let rivalWon = false;
    w.net.beforeSend(async (_signature, tx) => {
      if (rivalWon || kindOf(tx) !== "submit") return;
      rivalWon = true;
      w.net.beforeSend(null);
      await other.proveAndSubmit(
        { bounty: created.bounty, solution: SOLUTION },
        { signer: rival.signer },
      );
    });
    const error = await rejection(
      gw.proveAndSubmit({ bounty: created.bounty, solution: SOLUTION }, { signer: solver.signer }),
    );
    expect(error).toBeInstanceOf(ChainError);
    const detail = (error as ChainError).detail;
    // The submission was refused by the node's simulation: the bounty is full, and the upload is closed.
    expect(detail).toMatchObject({
      kind: "expired",
      bountyOver: "full",
      upload: "closed",
      submitSent: true,
    });
    w.dispose();
  }, 240_000);

  it("a part without an answer after the refusal is no unknown submission: the run ends by the network", async () => {
    const { w, gw, solver, bounty } = await arrange();
    const { address } = await findProofUploadAddress(bounty, solver.address, PROGRAM_ID);
    let submitted = false;
    let writesAfter = 0;
    // The parts written again after the refusal reach the node and never the chain.
    w.net.dropSendsWhen((_s, tx) => kindOf(tx) === "write" && submitted);
    w.net.beforeSend(async (_signature, tx) => {
      if (kindOf(tx) === "submit" && !submitted) {
        submitted = true;
        // Another client wrote other bytes into the upload after the last look: the program
        // refuses the submission (InvalidProof), which lands, and the parts are written again.
        const data = w.base.dataOf(address).slice();
        for (let i = 100; i < 140; i++) data[i] = (data[i] ?? 0) ^ 0xff;
        w.base.setRaw(address, PROGRAM_ID, data);
      } else if (kindOf(tx) === "write" && submitted) {
        writesAfter++;
        w.net.fail(
          ["getSignatureStatuses", "getClock", "getAccount", "getAccounts"],
          () => new Error("503"),
        );
      }
    });
    const error = await rejection(
      gw.proveAndSubmit({ bounty, solution: SOLUTION }, { signer: solver.signer }),
    );
    expect(writesAfter).toBeGreaterThan(0);
    expect(error).toBeInstanceOf(ChainError);
    const detail = (error as ChainError).detail;
    expect(detail.kind).not.toBe("outcome-unknown");
    expect(detail.upload).toBe("left");
    expect(detail.submitSent).toBe(true);
    w.dispose();
  }, 180_000);
});

describe("an opening that never reached the chain (spec 7.5)", () => {
  // The only transaction of the upload is the opening. It was refused by the node or lost, and no
  // read of the upload was answered: nothing is known to be there, so the error says nothing of an
  // upload left or of a deposit.
  const nothingLeft = async (
    setup: (w: Awaited<ReturnType<typeof arrange>>["w"]) => void,
    how: string,
  ) => {
    const { w, gw, t, solver, bounty } = await arrange();
    setup(w);
    const error = await rejection(
      gw.proveAndSubmit({ bounty, solution: SOLUTION }, { signer: solver.signer }),
    );
    expect(error, how).toBeInstanceOf(ChainError);
    const detail = (error as ChainError).detail;
    expect(detail.kind, how).not.toBe("outcome-unknown");
    expect(detail.upload, how).toBeUndefined();
    expect(detail.submitSent, how).toBeUndefined();
    expect(describeError(error).summary, how).not.toMatch(/deposit|upload/i);
    expect(w.net.sent.some((s) => kindOf(s.transaction) === "submit")).toBe(false);
    t.stop();
    w.dispose();
  };

  it("an opening the node refused says nothing of an upload left", async () => {
    await nothingLeft((w) => {
      w.net.beforeSend(async (_signature, tx) => {
        if (kindOf(tx) === "resize") throw new Error("the node is down");
      });
    }, "refused");
  }, 180_000);

  it("an opening that expired, with no read of the upload answered, says nothing of an upload left", async () => {
    await nothingLeft((w) => {
      w.net.dropSendsWhen((_s, tx) => kindOf(tx) === "resize");
      w.net.beforeSend(async (_signature, tx) => {
        if (kindOf(tx) === "resize")
          w.net.fail(["getAccount", "getAccounts"], () => new Error("503"));
      });
    }, "expired");
  }, 180_000);
});

describe("the wallet at the transaction that checks", () => {
  const uploaded = (t: { events: readonly ChainEvent[] }) =>
    t.events.some((e) => e.type === "step.finished" && e.step === "upload-proof");

  it("a wallet that declines it leaves the upload, and the proof is not submitted", async () => {
    const { w, gw, t, solver, bounty } = await arrange();
    solver.onSign = () => {
      if (uploaded(t)) solver.refuse(true);
    };
    const error = await rejection(
      gw.proveAndSubmit({ bounty, solution: SOLUTION }, { signer: solver.signer }),
    );
    expect(error).toBeInstanceOf(ChainError);
    const detail = (error as ChainError).detail;
    expect(detail.kind).toBe("wallet-rejected");
    expect(detail.upload).toBe("left");
    expect(detail.submitSent).toBeUndefined();
    expect(w.net.sent.some((s) => kindOf(s.transaction) === "submit")).toBe(false);
    expect(describeError(error).summary).toContain("The proof was not submitted.");
    expect(await gw.listProofUploads(solver.address)).toHaveLength(1);
    t.stop();
    w.dispose();
  }, 180_000);

  it("a run stopped after the wallet signed it, before it was sent, is unknown with that one signature, and the submission counts as sent", async () => {
    const { w, gw, t, solver, bounty } = await arrange();
    solver.onSign = () => {
      if (uploaded(t)) gw.dispose();
    };
    const error = await rejection(
      gw.proveAndSubmit({ bounty, solution: SOLUTION }, { signer: solver.signer }),
    );
    expect(error).toBeInstanceOf(ChainError);
    const detail = (error as ChainError).detail;
    expect(detail.kind).toBe("outcome-unknown");
    if (detail.kind !== "outcome-unknown") throw new Error("unreachable");
    expect(detail.signatures).toHaveLength(1);
    expect(detail.upload).toBe("left");
    expect(detail.submitSent).toBe(true);
    t.stop();
    w.dispose();
  }, 180_000);
});

describe("an upload that a run left", () => {
  async function leave() {
    const s = await arrange();
    const heal = cutAtWrite(s.w, 9);
    const error = await rejection(
      s.gw.proveAndSubmit({ bounty: s.bounty, solution: SOLUTION }, { signer: s.solver.signer }),
    );
    heal();
    return { ...s, error };
  }

  it("is listed with its deposit, and the next run goes on with it: no opening, and fewer parts are written than the proof has", async () => {
    const { w, gw, solver, bounty } = await leave();
    const left = await gw.listProofUploads(solver.address);
    expect(left).toHaveLength(1);
    expect(left[0]).toMatchObject({ bounty, solver: solver.address });
    expect(left[0]?.lamports).toBeGreaterThan(0n);
    const t2 = trace(gw);
    const before = w.net.sent.length;
    const result = await gw.proveAndSubmit(
      { bounty, solution: SOLUTION },
      { signer: solver.signer },
    );
    const kinds = w.net.sent.slice(before).map((s) => kindOf(s.transaction));
    expect(kinds).not.toContain("resize");
    const parts = Math.ceil(result.proofBytes / 967);
    const writes = kinds.filter((k) => k === "write").length;
    expect(writes).toBeLessThan(parts);
    expect(kinds.filter((k) => k === "submit")).toHaveLength(1);
    expect(await gw.listProofUploads(solver.address)).toEqual([]);
    // What the chain held at the first look counts as written, for the page's "N of M written".
    const [run] = selectOperations(
      foldActivity(createActivityState(), t2.events),
      (o) => o.info?.kind === "prove-and-submit",
    );
    expect(run?.proof?.chunkTotal).toBe(parts);
    expect(run?.proof?.chunksHeld).toBeGreaterThan(0);
    expect((run?.proof?.chunksHeld ?? 0) + writes).toBeGreaterThanOrEqual(parts - 1);
    // The step ended well, so the chain holds every part, those an earlier run wrote included.
    expect(run?.proof?.chunkCounts.confirmed).toBe(parts);
    t2.stop();
    w.dispose();
  }, 180_000);

  it("closeSubmission closes it from My submissions and returns the deposit; its errors never carry `upload`", async () => {
    const { w, gw, solver, bounty } = await leave();
    const [left] = await gw.listProofUploads(solver.address);
    const t2 = trace(gw);
    const result = await gw.closeSubmission({ bounty }, { signer: solver.signer });
    expect(result.closed).toBe("proof-upload");
    expect(result.rentReturned).toBe(left?.lamports);
    expect(await gw.listProofUploads(solver.address)).toEqual([]);
    const built = t2.events
      .filter((e) => e.type === "tx.built")
      .map((e) => (e.type === "tx.built" ? e.label : ""));
    expect(built).toEqual(["close-proof-upload"]);
    // Closed again: there is nothing to close, and the error says so without an `upload`.
    const error = await rejection(gw.closeSubmission({ bounty }, { signer: solver.signer }));
    expect(error).toBeInstanceOf(ChainError);
    expect((error as ChainError).detail.upload).toBeUndefined();
    t2.stop();
    w.dispose();
  }, 180_000);

  it("closing it with no answer is unknown, with the signature of the close, and is no failure", async () => {
    const { w, gw, t: _t, solver, bounty } = await leave();
    w.net.dropSendsWhen((_s, tx) => kindOf(tx) === "close");
    const controller = new AbortController();
    const off = gw.subscribe((e) => {
      if (e.type === "tx.sent") controller.abort();
    });
    const t2 = trace(gw);
    const error = await rejection(
      gw.closeSubmission({ bounty }, { signer: solver.signer, signal: controller.signal }),
    );
    off();
    expect(error).toBeInstanceOf(ChainError);
    const detail = (error as ChainError).detail;
    expect(detail.kind).toBe("outcome-unknown");
    if (detail.kind !== "outcome-unknown") throw new Error("unreachable");
    expect(detail.action).toBe("close-submission");
    expect(detail.signatures).toHaveLength(1);
    expect(detail.upload).toBeUndefined();
    const finished = t2.events.findLast((e) => e.type === "operation.finished");
    expect(finished?.type === "operation.finished" && finished.outcome).toBe("unknown");
    t2.stop();
    w.dispose();
  }, 180_000);
});
