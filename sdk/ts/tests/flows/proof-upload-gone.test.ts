// A submission from an upload whose upload was closed, or opened again at another length, by
// another client between the last look and the submission (spec 7.5): the answer is
// `InvalidStateError` "upload-changed" and no close is sent. Also the two runtime-error readers
// `isComputeExhausted` and `isWrongOwner`, and the claim that `instructions.recoverRent` takes.

import { SolanaError } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { isComputeExhausted, isWrongOwner } from "../../src/errors.ts";
import { InvalidStateError, UploadInUseError } from "../../src/index.ts";
import { rejectsWith } from "../support/svm/expect.ts";
import { api, cachedProver, createProofBounty, proofSetup } from "../support/svm/proof.ts";
import { programInstructions, sendsOf, uploadAddress } from "../support/svm/upload.ts";
import { PROGRAM_ID } from "../support/svm/world.ts";

const first = <T>(items: readonly T[]): T => {
  const item = items[0];
  if (item === undefined) throw new Error("empty");
  return item;
};
const isSubmit = (send: { transaction: Parameters<typeof programInstructions>[0] }) =>
  programInstructions(send.transaction)[0]?.name === "submit_uploaded_proof_sol";

describe("the upload is gone when the submission is sent", () => {
  it("another client closed it after the last look: upload-changed, and this call sends no close", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const upload = await uploadAddress(created.bounty, first(s.people).address);
    s.spy.onSend = (_v, send) => {
      if (!isSubmit(send)) return undefined;
      s.world.remove(upload);
      return undefined;
    };
    const e = await rejectsWith(
      api(s, 0).solve({ bounty: created.bounty, solution: s.solution }),
      InvalidStateError,
    );
    expect(e.reason).toBe("upload-changed");
    expect(sendsOf(s.spy.sends, "close_proof_upload")).toHaveLength(0);
    expect(s.world.exists(upload)).toBe(false);
  });

  it("another client opened it again at another length: upload-changed, and no close is sent", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const upload = await uploadAddress(created.bounty, first(s.people).address);
    s.spy.onSend = (_v, send) => {
      if (!isSubmit(send)) return undefined;
      const data = s.world.dataOf(upload);
      s.world.setRaw(upload, PROGRAM_ID, data.slice(0, data.length - 100));
      return undefined;
    };
    const e = await rejectsWith(
      api(s, 0).solve({ bounty: created.bounty, solution: s.solution }),
      InvalidStateError,
    );
    expect(e.reason).toBe("upload-changed");
    expect(sendsOf(s.spy.sends, "close_proof_upload")).toHaveLength(0);
    expect(s.world.exists(upload)).toBe(true);
  });
});

const failure = (raw: unknown, summary = "x") => ({ raw, summary }) as never;

describe("isComputeExhausted and isWrongOwner", () => {
  const solana = (code: number) => new SolanaError(code as never, {} as never);
  it.each([
    ["ComputationalBudgetExceeded", "text"],
    ["ProgramFailedToComplete", "text"],
  ])("isComputeExhausted names %s in text", (name) => {
    expect(isComputeExhausted(failure(`failed: ${name}`))).toBe(true);
  });
  it("isComputeExhausted names both in a JSON error", () => {
    expect(
      isComputeExhausted(failure({ InstructionError: [0, "ComputationalBudgetExceeded"] })),
    ).toBe(true);
    expect(isComputeExhausted(failure({ InstructionError: [0, "ProgramFailedToComplete"] }))).toBe(
      true,
    );
  });
  it("isWrongOwner names InvalidAccountOwner in text and in a JSON error", () => {
    expect(isWrongOwner(failure("InstructionError(0, InvalidAccountOwner)"))).toBe(true);
    expect(isWrongOwner(failure({ InstructionError: [0, "InvalidAccountOwner"] }))).toBe(true);
    expect(isWrongOwner(failure({ InstructionError: [0, { Custom: 6040 }] }))).toBe(false);
  });
  it("both read a name used as a key of the JSON error", () => {
    expect(
      isComputeExhausted(failure({ InstructionError: [0, { ProgramFailedToComplete: null }] })),
    ).toBe(true);
    expect(isWrongOwner(failure({ InstructionError: [0, { InvalidAccountOwner: null }] }))).toBe(
      true,
    );
    expect(
      isWrongOwner(failure({ InstructionError: [0, { ProgramFailedToComplete: null }] })),
    ).toBe(false);
  });
  it("neither matches the other's error, nor null", () => {
    const compute = failure({ InstructionError: [0, "ComputationalBudgetExceeded"] }, "plain");
    const owner = failure({ InstructionError: [0, "InvalidAccountOwner"] }, "plain");
    expect(isWrongOwner(compute)).toBe(false);
    expect(isComputeExhausted(owner)).toBe(false);
    expect(isComputeExhausted(failure("InvalidAccountOwner", "plain"))).toBe(false);
    expect(isWrongOwner(failure("ComputationalBudgetExceeded", "plain"))).toBe(false);
    expect(isWrongOwner(null)).toBe(false);
    expect(isComputeExhausted(null)).toBe(false);
  });
  it("as a SolanaError, each matches only its own code, also under a cause", async () => {
    const kit = await import("@solana/kit");
    const budget = kit.SOLANA_ERROR__INSTRUCTION_ERROR__COMPUTATIONAL_BUDGET_EXCEEDED;
    const complete = kit.SOLANA_ERROR__INSTRUCTION_ERROR__PROGRAM_FAILED_TO_COMPLETE;
    const owner = kit.SOLANA_ERROR__INSTRUCTION_ERROR__INVALID_ACCOUNT_OWNER;
    for (const code of [budget, complete]) {
      expect(isComputeExhausted(failure(solana(code), "plain"))).toBe(true);
      expect(isWrongOwner(failure(solana(code), "plain"))).toBe(false);
    }
    expect(isWrongOwner(failure(solana(owner), "plain"))).toBe(true);
    expect(isComputeExhausted(failure(solana(owner), "plain"))).toBe(false);
    const wrapped = new SolanaError(
      kit.SOLANA_ERROR__INSTRUCTION_ERROR__UNKNOWN as never,
      {
        cause: solana(owner),
      } as never,
    );
    // An error of another code wrapped around the owner's is found through its cause.
    expect(isWrongOwner(failure(wrapped, "plain"))).toBe(true);
    expect(isComputeExhausted(failure(wrapped, "plain"))).toBe(false);
  });
});

describe("instructions.recoverRent and the claim on the upload", () => {
  it("building the close of an upload while a solve of the client runs is refused", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const seen: unknown[] = [];
    s.spy.onSend = async (_v, send) => {
      if (programInstructions(send.transaction)[0]?.name !== "write_proof_upload") return undefined;
      if (seen.length === 0)
        seen.push(
          await api(s, 0)
            .instructions.recoverRent({ bounty: created.bounty })
            .catch((e: unknown) => e),
        );
      return undefined;
    };
    await api(s, 0).solve({ bounty: created.bounty, solution: s.solution });
    expect(seen[0]).toBeInstanceOf(UploadInUseError);
  });

  it("building the close of a winner record is not refused while a solve of the client runs", async () => {
    const s = await proofSetup({ scheme: 5, winners: 1, solvers: 1 });
    const created = await createProofBounty(s, { winners: 1 });
    const person = first(s.people);
    const seen: unknown[] = [];
    s.spy.onSend = async (_v, send) => {
      if (programInstructions(send.transaction)[0]?.name !== "write_proof_upload") return undefined;
      if (seen.length > 0) return undefined;
      // The same wallet wins from another client and the bounty is closed: the record outlives it while this call still holds the claim on its own upload.
      const other = s.world.client(person, { config: { provers: [cachedProver(5).prover] } });
      await other.sudokuBounty.solve({ bounty: created.bounty, solution: s.solution });
      s.world.remove(created.bounty);
      seen.push(
        await api(s, 0)
          .instructions.recoverRent({ bounty: created.bounty })
          .catch((e: unknown) => e),
      );
      return "drop";
    };
    await api(s, 0)
      .solve({ bounty: created.bounty, solution: s.solution })
      .catch(() => undefined);
    const built = seen[0] as { closes?: string };
    expect(built).not.toBeInstanceOf(Error);
    expect(built.closes).toBe("winner-record");
  });
});
