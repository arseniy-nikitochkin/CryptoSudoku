/**
 * Spec 7.2 "How a call ends": a failed read proves nothing; a call that stops
 * before the outcome is known fails with `OutcomeUnknown` carrying every
 * signature and its last valid block height.
 */

import { describe, expect, it } from "vitest";
import {
  AbortedError,
  NetworkError,
  OutcomeUnknownError,
  SigningFailedError,
} from "../../src/index.ts";
import { rejection, SOLUTION_A } from "../support/fake/fixtures.ts";
import { clientFor, limitedScenario, scenario } from "../support/fake/scenario.ts";
import { newKey, partialWallet, type WalletProbe } from "../support/fake/wallets.ts";
import { bySigning, connectionReset, tooManyRequests } from "../support/fake/world.ts";

const POLLING = ["getFinalizedBlock", "getSignatureStatuses"] as const;

type Scn = Awaited<ReturnType<typeof scenario>>;
const commitWith = (
  s: Scn,
  config: Record<string, never> = {},
  options: Parameters<ReturnType<typeof clientFor>["sudokuBounty"]["commit"]>[1] = {},
) =>
  clientFor(s, config).sudokuBounty.commit(
    { bounty: s.bounty.address, solution: SOLUTION_A },
    options,
  );

describe("a failed read does not end a call whose outcome can still be found", () => {
  it.each([
    ["a connection reset on a status query", connectionReset, "getSignatureStatuses"],
    ["a 429 on a status query", tooManyRequests, "getSignatureStatuses"],
    ["a connection reset on the finalized block", connectionReset, "getFinalizedBlock"],
    ["a 429 on the finalized block", tooManyRequests, "getFinalizedBlock"],
  ] as const)("one failure, %s, with the default configuration", async (_name, error, method) => {
    const s = await scenario();
    s.world.failReads(1, { methods: [method], error });
    const result = await commitWith(s);
    expect(s.world.signatures).toHaveLength(1);
    expect(result.transaction?.signatures).toEqual(s.world.signatures);
  });

  it("a short series of failures (three in a row) with the default configuration", async () => {
    const s = await scenario();
    s.world.failReads(3, { methods: ["getSignatureStatuses"], error: tooManyRequests });
    const result = await commitWith(s);
    expect(s.world.signatures).toHaveLength(1);
    expect(result.transaction?.signatures).toEqual(s.world.signatures);
  });

  it("failures that last 100 seconds are ridden out (the SDK repeats for up to two minutes)", async () => {
    const s = await scenario();
    s.world.failReads("always", { methods: [...POLLING], when: (w) => w.now < 100_000 });
    const result = await commitWith(s);
    expect(s.world.signatures).toHaveLength(1);
    expect(result.transaction?.signatures).toEqual(s.world.signatures);
  });

  it("a commit whose polling never works goes on until its deadline, and ends as unknown, never as failed (7.2 Failed reads)", async () => {
    const s = await scenario({ commitIn: 600 });
    s.world.policy = () => ({ kind: "drop" });
    s.world.failReads("always", { methods: [...POLLING] });
    const started = s.world.now;
    const error = await rejection(commitWith(s));
    expect(error).toBeInstanceOf(OutcomeUnknownError);
    expect(s.world.signatures).toHaveLength(1);
    const took = (s.world.now - started) / 1000;
    expect(took).toBeGreaterThan(180);
    expect(took).toBeGreaterThanOrEqual(590);
    expect(took).toBeLessThanOrEqual(700);
  });

  it("a close whose polling never works ends as unknown after about two minutes, never as failed (7.2 Failed reads)", async () => {
    const s = await limitedScenario("close");
    s.world.policy = () => ({ kind: "drop" });
    s.world.failReads("always", { methods: [...POLLING] });
    const started = s.world.now;
    const error = await rejection(s.run());
    expect(error).toBeInstanceOf(OutcomeUnknownError);
    expect(s.world.signatures).toHaveLength(1);
    const took = (s.world.now - started) / 1000;
    expect(took).toBeGreaterThanOrEqual(100);
    expect(took).toBeLessThanOrEqual(180);
  });

  it("a failed first send does not end the call: the SDK keeps resending and watching", async () => {
    const s = await scenario();
    s.world.failReads(2, { methods: ["sendTransaction"] });
    const result = await commitWith(s);
    expect(s.world.signatures).toHaveLength(1);
    expect(result.transaction?.signatures).toEqual(s.world.signatures);
    expect(s.world.sendsOf(s.world.signatures[0] as never).length).toBeGreaterThan(2);
  });

  it("a failed read of recent fees does not end the call", async () => {
    const s = await scenario();
    s.world.failReads("always", { methods: ["getRecentPrioritizationFees"] });
    const result = await commitWith(s);
    expect(s.world.signatures).toHaveLength(1);
    expect(result.transaction?.signatures).toHaveLength(1);
  });
});

describe("a call that stops with a signed transaction is OutcomeUnknown", () => {
  it("a permanent failure carries every signature and its last valid height", async () => {
    const s = await scenario();
    s.world.policy = bySigning([{ kind: "drop" }, { kind: "drop" }], { kind: "drop" });
    // Reads work until a second version is signed, then fail for good.
    s.world.failReads("always", {
      methods: [...POLLING],
      when: (w) => w.signatures.length >= 2,
    });
    const error = await rejection(commitWith(s));
    expect(error).toBeInstanceOf(OutcomeUnknownError);
    const unknown = error as OutcomeUnknownError;
    expect(s.world.signatures).toHaveLength(2);
    expect(unknown.attempts.map((a) => a.signature)).toEqual(s.world.signatures);
    expect(unknown.attempts.map((a) => a.lastValidBlockHeight)).toEqual(
      s.world.signatures.map((sig) => s.world.sendsOf(sig)[0]?.lastValidBlockHeight),
    );
    expect(unknown.kind).toBe("outcome-unknown");
  });

  it("a permanent failure of the very first status read, with one signature", async () => {
    const s = await scenario();
    s.world.policy = () => ({ kind: "drop" });
    s.world.failReads("always", { methods: ["getSignatureStatuses"], error: tooManyRequests });
    const error = await rejection(commitWith(s));
    expect(error).toBeInstanceOf(OutcomeUnknownError);
    expect((error as OutcomeUnknownError).attempts).toHaveLength(1);
    expect((error as OutcomeUnknownError).attempts[0]?.signature).toBe(s.world.signatures[0]);
  });

  it("an abort after signing, while waiting, carries the signature and its last valid height", async () => {
    const s = await scenario();
    s.world.policy = () => ({ kind: "drop" });
    const controller = new AbortController();
    s.world.after(5_000, () => controller.abort());
    const error = await rejection(commitWith(s, {}, { signal: controller.signal }));
    expect(error).toBeInstanceOf(OutcomeUnknownError);
    const unknown = error as OutcomeUnknownError;
    expect(unknown.attempts).toHaveLength(1);
    expect(unknown.attempts[0]?.signature).toBe(s.world.signatures[0]);
    expect(unknown.attempts[0]?.lastValidBlockHeight).toBe(s.world.sent[0]?.lastValidBlockHeight);
    // Nothing is signed after the abort.
    s.world.advance(1_000_000);
    expect(s.world.signatures).toHaveLength(1);
  });

  it("an abort after a second signature lists both", async () => {
    const s = await scenario();
    s.world.policy = () => ({ kind: "drop" });
    const controller = new AbortController();
    // Abort once the second version has been sent.
    s.world.after(0, () => {
      const watch = () => {
        if (s.world.signatures.length >= 2) controller.abort();
        else s.world.after(500, watch);
      };
      watch();
    });
    const error = await rejection(commitWith(s, {}, { signal: controller.signal }));
    expect(error).toBeInstanceOf(OutcomeUnknownError);
    expect((error as OutcomeUnknownError).attempts.map((a) => a.signature)).toEqual(
      s.world.signatures,
    );
    expect(s.world.signatures).toHaveLength(2);
  });

  it("an abort before signing sends nothing and asks the wallet for nothing", async () => {
    const s = await scenario();
    const probe: WalletProbe = { asked: 0, returned: [] };
    const wallet = partialWallet(s.solver, { probe });
    const controller = new AbortController();
    controller.abort();
    const error = await rejection(
      clientFor(s, { wallet }).sudokuBounty.commit(
        { bounty: s.bounty.address, solution: SOLUTION_A },
        { signal: controller.signal },
      ),
    );
    expect(error).toBeInstanceOf(AbortedError);
    expect(probe.asked).toBe(0);
    expect(s.world.sent).toHaveLength(0);
  });

  it("an abort while the wallet is asked to sign sends nothing and is not an unknown outcome", async () => {
    const s = await scenario();
    const controller = new AbortController();
    const wallet = partialWallet(s.solver, {
      refuse: () => {
        controller.abort();
        return controller.signal.reason as Error;
      },
    });
    const error = await rejection(
      clientFor(s, { wallet }).sudokuBounty.commit(
        { bounty: s.bounty.address, solution: SOLUTION_A },
        { signal: controller.signal },
      ),
    );
    expect(error).toBeInstanceOf(AbortedError);
    expect(s.world.sent).toHaveLength(0);
  });
});

describe("a read that fails before anything is signed", () => {
  it("fails with NetworkError and sends and signs nothing", async () => {
    const s = await scenario();
    const probe: WalletProbe = { asked: 0, returned: [] };
    const wallet = partialWallet(s.solver, { probe });
    s.world.failReads("always", { methods: ["getClock"] });
    const error = await rejection(
      clientFor(s, { wallet }).sudokuBounty.commit({
        bounty: s.bounty.address,
        solution: SOLUTION_A,
      }),
    );
    expect(error).toBeInstanceOf(NetworkError);
    expect(probe.asked).toBe(0);
    expect(s.world.sent).toHaveLength(0);
  });

  it("a refused first signature is a signing error, not an unknown outcome, and nothing is sent", async () => {
    const s = await scenario();
    const wallet = partialWallet(await newKey().then(() => s.solver), {
      refuse: () => new Error("user rejected"),
    });
    const error = await rejection(
      clientFor(s, { wallet }).sudokuBounty.commit({
        bounty: s.bounty.address,
        solution: SOLUTION_A,
      }),
    );
    expect(error).toBeInstanceOf(SigningFailedError);
    expect(s.world.sent).toHaveLength(0);
  });
});
