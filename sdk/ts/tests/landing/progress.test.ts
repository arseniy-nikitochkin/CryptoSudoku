/**
 * Spec 7.2 "Progress": for each transaction, the signature, each stage with its
 * slot, its blockhash and last valid block height, each resend, its expiry,
 * each new signature with its fee, the error of a failure; and it ends with the
 * outcome of the action.
 */

import { describe, expect, it } from "vitest";
import { OutcomeUnknownError } from "../../src/index.ts";
import { of, recorder, rejection, SOLUTION_A } from "../support/fake/fixtures.ts";
import { clientFor, revealScenario, scenario } from "../support/fake/scenario.ts";
import { partialWallet } from "../support/fake/wallets.ts";
import { priorityLamports } from "../support/fake/wire.ts";
import { bySigning, programFailure } from "../support/fake/world.ts";

type Scn = Awaited<ReturnType<typeof scenario>>;
const commit = (s: Scn, onProgress: (r: never) => void, extra: Record<string, unknown> = {}) =>
  clientFor(s).sudokuBounty.commit(
    { bounty: s.bounty.address, solution: SOLUTION_A },
    { onProgress: onProgress as never, ...extra },
  );

const types = (reports: readonly { type: string }[]) => reports.map((r) => r.type);

describe("a success", () => {
  it("reports signed, sent, processed, confirmed, the outcome, and later finalized, with their content", async () => {
    const s = await scenario();
    const { reports, onProgress } = recorder();
    const result = await commit(s, onProgress);
    await result.transaction?.finalized;
    const order = types(reports);
    const at = (t: string) => order.indexOf(t);
    expect(at("signed")).toBe(0);
    expect(at("sent")).toBe(1);
    expect(at("processed")).toBeGreaterThan(at("sent"));
    expect(at("confirmed")).toBeGreaterThan(at("processed"));
    expect(at("outcome")).toBeGreaterThan(at("confirmed"));
    expect(at("finalized")).toBeGreaterThan(at("confirmed"));
    for (const stage of ["signed", "sent", "processed", "confirmed", "finalized", "outcome"]) {
      expect(order.filter((t) => t === stage)).toHaveLength(1);
    }

    const sent = s.world.sent[0];
    const landing = s.world.landing(sent?.signature as never);
    const [signed] = of(reports, "signed");
    expect(signed).toMatchObject({
      label: "commit",
      signing: 1,
      signature: sent?.signature,
      blockhash: sent?.parsed.blockhash,
      lastValidBlockHeight: sent?.lastValidBlockHeight,
      priceMicroLamports: sent?.parsed.priceMicroLamports,
      computeUnitLimit: sent?.parsed.computeUnitLimit,
      feePayer: s.solver.address,
      capped: false,
    });
    expect(signed?.feeLamports).toBe(
      5_000n +
        priorityLamports(sent?.parsed.priceMicroLamports ?? 0n, sent?.parsed.computeUnitLimit ?? 0),
    );
    expect(of(reports, "sent")[0]).toMatchObject({
      signature: sent?.signature,
      preflight: "passed",
    });
    const slot = (landing?.height ?? 0n) + s.world.slotOffset;
    expect(of(reports, "processed")[0]).toMatchObject({ signature: sent?.signature, slot });
    expect(of(reports, "confirmed")[0]).toMatchObject({ signature: sent?.signature, slot });
    expect(of(reports, "finalized")[0]).toMatchObject({ signature: sent?.signature, slot });
    expect(of(reports, "outcome")[0]).toMatchObject({
      action: "commit",
      outcome: "landed",
      signatures: [sent?.signature],
    });
    const ids = new Set(
      reports.filter((r) => "txId" in r).map((r) => (r as { txId: string }).txId),
    );
    expect(ids.size).toBe(1);
  });

  it("makes the outcome the last report before finalization", async () => {
    const s = await scenario();
    const { reports, onProgress } = recorder();
    const result = await commit(s, onProgress);
    await result.transaction?.finalized;
    const nonFinal = reports.filter((r) => r.type !== "finalized");
    expect(nonFinal.at(-1)?.type).toBe("outcome");
  });

  it("is not changed by a callback that throws", async () => {
    const s = await scenario();
    const result = await commit(s, () => {
      throw new Error("the callback is broken");
    });
    expect(result.transaction?.signatures).toHaveLength(1);
  });
});

describe("an expiry with a new signature", () => {
  it("reports each resend, the expiry, and the new signature with its fee, then the outcome with both signatures", async () => {
    const s = await scenario();
    s.world.policy = bySigning([{ kind: "drop" }], { kind: "land" });
    const { reports, onProgress } = recorder();
    await commit(s, onProgress);
    const [first, second] = s.world.signatures;
    const signed = of(reports, "signed");
    expect(signed).toHaveLength(2);
    expect(signed.map((r) => r.signing)).toEqual([1, 2]);
    expect(signed.map((r) => r.signature)).toEqual([first, second]);
    expect(signed[0]?.txId).toBe(signed[1]?.txId);
    expect(signed[1]?.blockhash).not.toBe(signed[0]?.blockhash);
    expect(signed[1]?.priceMicroLamports).toBe((signed[0]?.priceMicroLamports ?? 0n) * 2n);
    expect(signed[1]?.feeLamports ?? 0n).toBeGreaterThan(signed[0]?.feeLamports ?? 0n);
    expect(signed[1]?.lastValidBlockHeight ?? 0n).toBeGreaterThan(
      signed[0]?.lastValidBlockHeight ?? 0n,
    );

    const resentFirst = of(reports, "resent").filter((r) => r.signature === first);
    expect(resentFirst.length).toBeGreaterThan(0);
    expect(resentFirst.map((r) => r.resend)).toEqual(resentFirst.map((_, i) => i + 1));

    const [expired] = of(reports, "expired");
    expect(expired).toMatchObject({
      signature: first,
      lastValidBlockHeight: signed[0]?.lastValidBlockHeight,
    });

    const order = types(reports);
    const iSigned1 = order.indexOf("signed");
    const iExpired = order.indexOf("expired");
    const iSigned2 = order.indexOf("signed", iSigned1 + 1);
    expect(iSigned1).toBeLessThan(iExpired);
    expect(iExpired).toBeLessThan(iSigned2);
    expect(of(reports, "outcome")[0]).toMatchObject({
      outcome: "landed",
      signatures: [first, second],
    });
    for (const stage of ["processed", "confirmed", "finalized"] as const) {
      for (const r of of(reports, stage)) expect(r.signature).toBe(second);
    }
  });

  it("marks a price that the cap limited", async () => {
    const s = await scenario({ prizePerWinner: 100_000n });
    s.world.fees = [10n ** 15n];
    s.world.policy = bySigning([{ kind: "drop" }], { kind: "land" });
    const { reports, onProgress } = recorder();
    await commit(s, onProgress);
    expect(of(reports, "signed").map((r) => r.capped)).toEqual([true, true]);
  });
});

describe("a failure", () => {
  it("reports the landed error after its stages, then the outcome as failed", async () => {
    const s = await scenario();
    s.world.policy = () => ({ kind: "land", err: programFailure(6014, 2) });
    const { reports, onProgress } = recorder();
    await rejection(commit(s, onProgress));
    const order = types(reports);
    expect(order.slice(0, 2)).toEqual(["signed", "sent"]);
    expect(order).toContain("confirmed");
    const [failed] = of(reports, "failed");
    expect(failed).toMatchObject({
      signature: s.world.signatures[0],
      landed: true,
      stage: "execution",
    });
    expect(failed?.error?.customCode).toBe(6014);
    expect(order.indexOf("failed")).toBeGreaterThan(order.indexOf("confirmed"));
    expect(order.at(-1)).toBe("outcome");
    expect(of(reports, "outcome")[0]?.outcome).toBe("failed");
  });

  it("reports a failed simulation as a failure that paid no fee", async () => {
    const s = await scenario();
    s.world.policy = () => ({ kind: "preflight-failed", failure: programFailure(6014, 2) });
    const { reports, onProgress } = recorder();
    await rejection(commit(s, onProgress));
    const [failed] = of(reports, "failed");
    expect(failed).toMatchObject({
      stage: "preflight",
      landed: false,
      signature: s.world.signatures[0],
    });
    expect(failed?.error?.customCode).toBe(6014);
    expect(of(reports, "processed")).toHaveLength(0);
    expect(of(reports, "outcome")[0]?.outcome).toBe("failed");
  });

  it("reports a refused signature with no signature", async () => {
    const s = await scenario();
    const { reports, onProgress } = recorder();
    const wallet = partialWallet(s.solver, { refuse: () => new Error("no") });
    await rejection(
      clientFor(s, { wallet }).sudokuBounty.commit(
        { bounty: s.bounty.address, solution: SOLUTION_A },
        { onProgress },
      ),
    );
    expect(of(reports, "signed")).toHaveLength(0);
    expect(of(reports, "failed")[0]).toMatchObject({
      stage: "signature",
      signature: null,
      landed: false,
    });
    expect(of(reports, "outcome")[0]?.outcome).toBe("failed");
  });

  it("reports both transactions of a reveal whose claim failed, and ends landed", async () => {
    const s = await revealScenario();
    s.world.policy = bySigning([{ kind: "land", err: programFailure(6017, 3) }], { kind: "land" });
    const { reports, onProgress } = recorder();
    await clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address }, { onProgress });
    const signed = of(reports, "signed");
    expect(signed.map((r) => r.label)).toEqual(["reveal-and-claim", "reveal"]);
    expect(signed[0]?.txId).not.toBe(signed[1]?.txId);
    expect(of(reports, "failed")[0]).toMatchObject({ stage: "execution", landed: true });
    const outcomes = of(reports, "outcome");
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]?.outcome).toBe("landed");
  });
});

describe("an unknown outcome", () => {
  it("ends with the outcome unknown and every signature", async () => {
    const s = await scenario();
    s.world.policy = () => ({ kind: "drop" });
    s.world.failReads("always", {
      methods: ["getSignatureStatuses"],
      when: (w) => w.signatures.length >= 2,
    });
    s.world.policy = bySigning([{ kind: "drop" }], { kind: "drop" });
    const { reports, onProgress } = recorder();
    const error = await rejection(commit(s, onProgress));
    expect(error).toBeInstanceOf(OutcomeUnknownError);
    const outcome = of(reports, "outcome");
    expect(outcome).toHaveLength(1);
    expect(outcome[0]).toMatchObject({ outcome: "unknown", signatures: s.world.signatures });
    expect(reports.at(-1)?.type).toBe("outcome");
    expect(s.world.signatures).toHaveLength(2);
    expect(of(reports, "expired")).toHaveLength(1);
  });

  it("reports an abort after signing as unknown", async () => {
    const s = await scenario();
    s.world.policy = () => ({ kind: "drop" });
    const controller = new AbortController();
    s.world.after(3_000, () => controller.abort());
    const { reports, onProgress } = recorder();
    await rejection(commit(s, onProgress, { signal: controller.signal }));
    expect(of(reports, "outcome")[0]).toMatchObject({
      outcome: "unknown",
      signatures: s.world.signatures,
    });
  });
});
