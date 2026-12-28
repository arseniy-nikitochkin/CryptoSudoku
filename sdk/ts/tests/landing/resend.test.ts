/**
 * Spec 7.2 "Landing transactions": "Resending" and "Signing again".
 * A signed transaction is resent unchanged; the action is signed again only
 * after the old version can no longer land.
 */

import { describe, expect, it } from "vitest";
import { OutcomeUnknownError } from "../../src/index.ts";
import { rejection, SOLUTION_A } from "../support/fake/fixtures.ts";
import { clientFor, scenario } from "../support/fake/scenario.ts";
import { bySigning } from "../support/fake/world.ts";

const commitOf = (s: Awaited<ReturnType<typeof scenario>>) =>
  clientFor(s).sudokuBounty.commit({
    bounty: s.bounty.address,
    solution: SOLUTION_A,
  });

describe("resending", () => {
  it("resends the same bytes, never a new signature, while the transaction can still land", async () => {
    const s = await scenario();
    s.world.policy = (tx) => (tx.sendIndex < 4 ? { kind: "drop" } : { kind: "land" });
    const result = await commitOf(s);
    expect(s.world.signatures).toHaveLength(1);
    const [signature] = s.world.signatures;
    const sends = s.world.sendsOf(signature as never);
    expect(sends.length).toBe(4);
    for (const send of sends)
      expect(Buffer.from(send.parsed.wire)).toEqual(Buffer.from(sends[0]?.parsed.wire ?? []));
    expect(result.transaction?.signatures).toEqual([signature]);
  });

  it("does not sign again while a late transaction can still land", async () => {
    const s = await scenario();
    // Lands 50 s after it is sent; the blockhash is valid for 60 s of blocks.
    s.world.policy = () => ({ kind: "land", afterMs: 50_000 });
    const result = await commitOf(s);
    expect(s.world.signatures).toHaveLength(1);
    expect(result.transaction?.signatures).toHaveLength(1);
    expect(s.world.landedSignatures()).toEqual(s.world.signatures);
  });

  it("does not resend a transaction that has a status", async () => {
    const s = await scenario();
    s.world.policy = () => ({ kind: "land", afterMs: 800, confirmAfterBlocks: 40 });
    await commitOf(s);
    const [signature] = s.world.signatures;
    const landing = s.world.landing(signature as never);
    expect(landing).toBeDefined();
    for (const send of s.world.sendsOf(signature as never)) {
      expect(send.atMs).toBeLessThanOrEqual(landing?.atMs ?? 0);
    }
  });

  it("does not sign again while a status exists, even after the finalized height passes the last valid height", async () => {
    const s = await scenario();
    // Included at once, but only processed for 400 blocks (160 s): far past expiry of the blockhash.
    s.world.policy = () => ({ kind: "land", afterMs: 800, confirmAfterBlocks: 400 });
    const result = await commitOf(s);
    expect(s.world.signatures).toHaveLength(1);
    expect(result.transaction?.signatures).toHaveLength(1);
    const [signature] = s.world.signatures;
    const sent = s.world.sendsOf(signature as never)[0];
    // The finalized height really was past the last valid height while the SDK waited.
    const finalizedAtEnd = s.world.heightAt("finalized");
    expect(finalizedAtEnd).toBeGreaterThan(sent?.lastValidBlockHeight ?? 0n);
  });

  it("does not sign again while a status query fails, however far the finalized height has gone", async () => {
    const s = await scenario();
    s.world.policy = () => ({ kind: "drop" });
    // From the moment expiry could be proven, every status query fails.
    s.world.failReads("always", {
      methods: ["getSignatureStatuses"],
      when: (w) => w.heightAt("finalized") > (w.sent[0]?.lastValidBlockHeight ?? 1n << 62n),
    });
    const error = await rejection(commitOf(s));
    expect(error).toBeInstanceOf(OutcomeUnknownError);
    expect(s.world.signatures).toHaveLength(1);
    expect((error as OutcomeUnknownError).attempts.map((a) => a.signature)).toEqual(
      s.world.signatures,
    );
    expect((error as OutcomeUnknownError).attempts[0]?.lastValidBlockHeight).toBe(
      s.world.sent[0]?.lastValidBlockHeight,
    );
    // The condition for proving expiry did hold: the finalized height is past the last valid height.
    expect(s.world.heightAt("finalized")).toBeGreaterThan(
      s.world.sent[0]?.lastValidBlockHeight ?? 0n,
    );
  });

  it("does not sign again when the status answer comes from a node behind the finalized block", async () => {
    const s = await scenario();
    // The transaction lands at once, but the node that answers status queries is 160 s behind
    // and shows nothing for a long while. The finalized height passes the last valid height
    // meanwhile, so only the answer's age keeps the SDK from calling the transaction expired.
    s.world.statusLagBlocks = 400;
    s.world.after(100_000, () => {
      s.world.statusLagBlocks = 0;
    });
    const result = await commitOf(s);
    expect(s.world.signatures).toHaveLength(1);
    expect(result.transaction?.signatures).toHaveLength(1);
    const lagging = s.world.statusQueries.filter(
      (q) => q.contextSlot < s.world.slotAt("finalized") - 100n,
    );
    expect(lagging.length).toBeGreaterThan(0);
  });

  it("does not sign again when the node that answers is stuck below the finalized block's slot", async () => {
    const s = await scenario();
    // The transaction lands at once; the node that answers status queries is stuck 1 block short of it.
    s.world.statusPinnedHeight = s.world.processedHeight - 1n;
    const controller = new AbortController();
    s.world.after(300_000, () => controller.abort());
    const error = await rejection(
      clientFor(s).sudokuBounty.commit(
        { bounty: s.bounty.address, solution: SOLUTION_A },
        { signal: controller.signal },
      ),
    );
    expect(error).toBeInstanceOf(OutcomeUnknownError);
    expect(s.world.signatures).toHaveLength(1);
    expect(s.world.heightAt("finalized")).toBeGreaterThan(
      s.world.sent[0]?.lastValidBlockHeight ?? 0n,
    );
  });

  it("after a proven expiry signs exactly once more, with a higher fee, and lands that one", async () => {
    const s = await scenario();
    s.world.policy = bySigning([{ kind: "drop" }], { kind: "land" });
    const result = await commitOf(s);
    expect(s.world.signatures).toHaveLength(2);
    const [first, second] = s.world.signatures;
    const a = s.world.sendsOf(first as never)[0];
    const b = s.world.sendsOf(second as never)[0];
    expect(b?.parsed.priceMicroLamports).toBe((a?.parsed.priceMicroLamports ?? 0n) * 2n);
    expect(b?.parsed.priceMicroLamports ?? 0n).toBeGreaterThan(a?.parsed.priceMicroLamports ?? 0n);
    // Not before the finalized height passed the first version's last valid height.
    const finalizedWhenSigned = s.world.heightAtMs(b?.atMs ?? 0, "finalized");
    expect(finalizedWhenSigned).toBeGreaterThan(a?.lastValidBlockHeight ?? 0n);
    expect(s.world.landedSignatures()).toEqual([second]);
    expect(result.transaction?.signatures).toEqual([first, second]);
    // The first version is never sent again once the second exists.
    for (const send of s.world.sendsOf(first as never))
      expect(send.atMs).toBeLessThan(b?.atMs ?? 0);
  });

  it("asks every status query to search the transaction history", async () => {
    const s = await scenario();
    s.world.policy = bySigning([{ kind: "drop" }], { kind: "land" });
    await commitOf(s);
    expect(s.world.statusQueries.length).toBeGreaterThan(0);
    for (const query of s.world.statusQueries) expect(query.searchTransactionHistory).toBe(true);
  });

  it("finds a transaction that landed long ago only through the history search, and does not sign again", async () => {
    const s = await scenario();
    // The transaction lands at once; every read fails for 110 s (inside the two minutes the SDK
    // keeps repeating) while it ages out of the node's recent-status cache; then reads work again.
    s.world.failReads("always", { when: (w) => w.now > 1_000 && w.now < 110_000 });
    const result = await commitOf(s);
    expect(s.world.signatures).toHaveLength(1);
    expect(result.transaction?.signatures).toHaveLength(1);
  });
});
