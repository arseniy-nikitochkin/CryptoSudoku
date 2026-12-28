/**
 * Spec 7.2 "Simulation" and "Resending" as corrected for round 3: the first send is waited for
 * up to 5 seconds and nothing is resent before it has answered or that time is over; after that a
 * failed simulation that arrives late changes nothing, because a resend may have put the
 * transaction on the chain. Also "Resending": expiry is proven by a status answer at or after the
 * slot of the first finalized block seen past the last valid height, and "Failed reads": a node that
 * never answers ends a call without a deadline after about two minutes, the waits included.
 *
 * Every test here also runs under the fake's guard (it fails any test in which a version is signed
 * while an earlier, broadcast version of the same action could still land).
 */

import { describe, expect, it } from "vitest";
import { NetworkError, TransactionFailedError } from "../../src/index.ts";
import { rejection, SOLUTION_A } from "../support/fake/fixtures.ts";
import {
  clientFor,
  limitedScenario,
  revealScenario,
  type Scenario,
  scenario,
} from "../support/fake/scenario.ts";
import {
  type Failure,
  type FakeWorld,
  outOfCompute,
  type Policy,
  programFailure,
} from "../support/fake/world.ts";

const insufficientFunds: Failure = {
  raw: { InstructionError: [2, "InsufficientFunds"] },
  instructionIndex: 2,
  customCode: null,
  summary: "Instruction 2 failed: insufficient funds.",
};

const failures: [string, Failure][] = [
  ["out of compute", outOfCompute(2)],
  ["a program error", programFailure(6003, 2)],
  ["insufficient funds", insufficientFunds],
];

type Kind = "commit" | "reveal" | "create";

interface Run {
  readonly s: Scenario;
  readonly world: FakeWorld;
  /** Calls the action; resolves with what the call returned. */
  readonly call: () => Promise<unknown>;
  /** What landing does to the chain: the sequence numbers given to landed commits. */
  readonly seqs: number[];
}

async function prepare(kind: Kind): Promise<Run> {
  const seqs: number[] = [];
  if (kind === "commit") {
    const s = await scenario();
    return {
      s,
      world: s.world,
      seqs,
      call: () =>
        clientFor(s).sudokuBounty.commit({ bounty: s.bounty.address, solution: SOLUTION_A }),
    };
  }
  if (kind === "reveal") {
    const s = await revealScenario();
    return {
      s,
      world: s.world,
      seqs,
      call: () => clientFor(s).sudokuBounty.reveal({ bounty: s.bounty.address }),
    };
  }
  const s = await limitedScenario("create");
  return { s, world: s.world, seqs, call: () => s.run() };
}

/** Policy: the first send of the first version answers with `failure` after `answerAfterMs`; resends are as given. */
function policyOf(
  run: Run,
  failure: Failure,
  answerAfterMs: number,
  resend: "lands" | "dropped",
): Policy {
  return (tx, world) => {
    const effect = () => run.seqs.push(world.landedSignatures().length - 1);
    if (tx.signingIndex > 0) return { kind: "land", effect };
    if (tx.sendIndex === 1) return { kind: "preflight-failed", failure, answerAfterMs };
    // A slow landing: the late answer of the first send arrives while the resend is still on its way.
    return resend === "lands" ? { kind: "land", afterMs: 20_000, effect } : { kind: "drop" };
  };
}

const kinds: Kind[] = ["commit", "reveal", "create"];
const NO_HANG = { timeout: 10_000 };

describe("a failed simulation that answers after the first send was waited for (7.2 Simulation)", () => {
  for (const kind of kinds) {
    it.each(failures)(
      `${kind}: with %s, after a resend went out and lands: no second signature, no failure, and the landing is the result`,
      NO_HANG,
      async (_name, failure) => {
        const run = await prepare(kind);
        run.world.policy = policyOf(run, failure, 6_000, "lands");
        await run.call();
        expect(run.world.signatures).toHaveLength(1);
        expect(run.world.landedSignatures()).toEqual(run.world.signatures);
        // The resend went out after the 5 seconds of the first send, and not before.
        const sends = run.world.sendsOf(run.world.signatures[0] as never);
        expect(sends.length).toBeGreaterThanOrEqual(2);
        expect(sends[1]?.atMs ?? 0).toBeGreaterThanOrEqual((sends[0]?.atMs ?? 0) + 5_000);
        // A commit that lands is the first version, so it has the first sequence number.
        if (kind === "commit") expect(run.seqs).toEqual([0]);
      },
    );

    it.each(failures)(
      `${kind}: with %s, when the resend never lands: a second signature only after the proven expiry`,
      NO_HANG,
      async (_name, failure) => {
        const run = await prepare(kind);
        run.world.policy = policyOf(run, failure, 6_000, "dropped");
        await run.call();
        expect(run.world.signatures).toHaveLength(2);
        const [first, second] = run.world.signatures.map((sig) => run.world.sendsOf(sig)[0]);
        expect(run.world.heightAtMs(second?.atMs ?? 0, "finalized")).toBeGreaterThan(
          first?.lastValidBlockHeight ?? 0n,
        );
        expect(run.world.landedSignatures()).toEqual([run.world.signatures[1]]);
      },
    );
  }
});

describe("a failed simulation that answers within the 5 seconds (7.2 Simulation)", () => {
  for (const kind of kinds) {
    it(
      `${kind}: out of compute: nothing was resent, and the call signs again once with twice the limit`,
      NO_HANG,
      async () => {
        const run = await prepare(kind);
        run.world.policy = policyOf(run, outOfCompute(2), 3_000, "dropped");
        await run.call();
        expect(run.world.signatures).toHaveLength(2);
        const [first, second] = run.world.signatures.map((sig) => run.world.sendsOf(sig));
        expect(first).toHaveLength(1);
        expect(second?.[0]?.parsed.computeUnitLimit).toBe(
          (first?.[0]?.parsed.computeUnitLimit ?? 0) * 2,
        );
      },
    );

    it(
      `${kind}: a program error: nothing was resent, and the call ends with the failed simulation`,
      NO_HANG,
      async () => {
        const run = await prepare(kind);
        run.world.policy = policyOf(run, programFailure(6003, 2), 3_000, "dropped");
        const error = await rejection(run.call());
        expect(error).toBeInstanceOf(TransactionFailedError);
        expect((error as TransactionFailedError).landed).toBe(false);
        expect((error as TransactionFailedError).stage).toBe("preflight");
        expect(run.world.signatures).toHaveLength(1);
        expect(run.world.sent).toHaveLength(1);
      },
    );
  }
});

describe("a status node that stays behind the finalized block (7.2 Resending)", () => {
  it.each([40, 100])(
    "%i blocks behind: the expiry is still proven, by the slot of the first finalized block seen past the last valid height",
    NO_HANG,
    async (lag) => {
      // A short commit window, so that a call that cannot prove the expiry ends soon.
      const s = await scenario({ commitIn: 400 });
      s.world.statusLagBlocks = lag;
      s.world.policy = (tx) => (tx.signingIndex === 0 ? { kind: "drop" } : { kind: "land" });
      await clientFor(s).sudokuBounty.commit({ bounty: s.bounty.address, solution: SOLUTION_A });
      expect(s.world.signatures).toHaveLength(2);
      const [first, second] = s.world.signatures.map((sig) => s.world.sendsOf(sig)[0]);
      const provable = (first?.lastValidBlockHeight ?? 0n) + BigInt(s.world.finalizedLag) + 1n;
      const late = Number(s.world.heightAtMs(second?.atMs ?? 0, "processed") - provable);
      expect(late).toBeGreaterThanOrEqual(0);
      // The answer has to reach the slot of the first finalized block seen past the height: the lag, less the finalized lag, and a poll.
      expect(late).toBeLessThanOrEqual(lag + 20);
    },
  );
});

describe("a node that never answers (7.2 Failed reads)", () => {
  it(
    "ends a call without a deadline after about two minutes of simulated time, the waits included",
    NO_HANG,
    async () => {
      const s = await limitedScenario("close");
      s.world.hangRequests("always");
      const error = await rejection(s.run());
      expect(error).toBeInstanceOf(NetworkError);
      expect(s.world.now / 1000).toBeGreaterThanOrEqual(100);
      expect(s.world.now / 1000).toBeLessThanOrEqual(160);
      expect(s.world.sent).toHaveLength(0);
    },
  );
});
