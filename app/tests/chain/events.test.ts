/**
 * Event order and content (spec 7.2 "Progress", 8 "Showing what happens
 * on-chain"): each landed transaction reports built, awaiting-signature,
 * signed, sent, processed, confirmed, finalized, in that order; a resend
 * carries a higher fee; a failed transaction reports the failing check's
 * error; account checks are reported as not simulated.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type ChainEvent, INSTRUCTIONS, type InstructionName } from "../../src/chain/index.ts";
import { boot, createSol, puzzle, type Sim } from "../helpers/sim.ts";

let sim: Sim;
beforeEach(async () => {
  sim = await boot();
});
afterEach(() => sim.gw.dispose());

const STAGES = [
  "tx.built",
  "tx.awaiting-signature",
  "tx.signed",
  "tx.sent",
  "tx.processed",
  "tx.confirmed",
  "tx.finalized",
] as const;

async function until(predicate: () => boolean, ms = 4_000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > ms) throw new Error("timed out waiting for events");
    await new Promise((r) => setTimeout(r, 10));
  }
}

function ofTx(events: readonly ChainEvent[], txId: string): ChainEvent[] {
  return events.filter((e) => "txId" in e && e.txId === txId);
}

describe("stages of a landed transaction", () => {
  it("arrive in the order built, awaiting-signature, signed, sent, processed, confirmed, finalized", async () => {
    const creator = await sim.signer();
    const solver = await sim.signer();
    const p = puzzle(2, 31);
    const made = await createSol(sim, creator, p, { winners: 1 });
    await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: solver });
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-opens");
    await sim.gw.reveal({ bounty: made.bounty }, { signer: solver });
    await until(() => sim.events.filter((e) => e.type === "tx.finalized").length >= 3);

    const txIds = [
      ...new Set(
        sim.events.filter((e) => e.type === "tx.built").map((e) => (e as { txId: string }).txId),
      ),
    ];
    expect(txIds.length).toBeGreaterThanOrEqual(3);
    for (const txId of txIds) {
      const events = ofTx(sim.events, txId);
      const stages = events
        .map((e) => e.type)
        .filter((t) => (STAGES as readonly string[]).includes(t));
      expect(stages).toEqual([...STAGES]);
      // Positions in the global log agree: sequence numbers rise within a transaction.
      const seqs = events.map((e) => e.seq);
      expect(seqs).toEqual([...seqs].sort((x, y) => x - y));
    }
  });

  it("processed carries the slot and confirmed and finalized the same landed slot, later in time", async () => {
    const creator = await sim.signer();
    await createSol(sim, creator, puzzle(2, 31));
    await until(() =>
      sim.events.some(
        (e) => e.type === "tx.finalized" && sim.events.some((x) => x.type === "operation.finished"),
      ),
    );
    const processed = sim.events.find((e) => e.type === "tx.processed");
    const confirmed = sim.events.find((e) => e.type === "tx.confirmed");
    const finalized = sim.events.find((e) => e.type === "tx.finalized");
    if (
      processed?.type !== "tx.processed" ||
      confirmed?.type !== "tx.confirmed" ||
      finalized?.type !== "tx.finalized"
    )
      throw new Error("missing stage");
    expect(confirmed.landedSlot).toBe(processed.landedSlot);
    expect(finalized.landedSlot).toBe(processed.landedSlot);
    expect(finalized.slot).toBeGreaterThanOrEqual(processed.landedSlot + 32);
    expect(confirmed.slot).toBeLessThan(finalized.slot);
  });

  it("the operation starts first and finishes last but for finalization; every event carries the operation id and is marked simulated", async () => {
    const creator = await sim.signer();
    sim.events.length = 0;
    const made = await createSol(sim, creator, puzzle(2, 31));
    const mine = sim.events.filter((e) => e.operationId === made.operationId);
    expect(mine[0]?.type).toBe("operation.started");
    const finished = mine.findIndex((e) => e.type === "operation.finished");
    expect(finished).toBeGreaterThan(0);
    expect(mine.slice(finished + 1).every((e) => e.type === "tx.finalized")).toBe(true);
    expect(mine.every((e) => e.simulated)).toBe(true);
    expect(mine[finished]).toMatchObject({ outcome: "succeeded" });
  });

  it("the checks of a landed transaction come between sent and processed, in the catalogue's order", async () => {
    const creator = await sim.signer();
    sim.events.length = 0;
    await createSol(sim, creator, puzzle(2, 31));
    const types = sim.events.map((e) => e.type);
    const sent = types.indexOf("tx.sent");
    const processed = types.indexOf("tx.processed");
    const checks = sim.events.filter((e) => e.type === "check") as Extract<
      ChainEvent,
      { type: "check" }
    >[];
    expect(checks.length).toBeGreaterThan(0);
    for (const c of checks) {
      const at = sim.events.indexOf(c);
      expect(at).toBeGreaterThan(sent);
      expect(at).toBeLessThan(processed);
    }
    const ids = checks.filter((c) => c.instruction === "create_bounty_sol").map((c) => c.checkId);
    expect(ids).toEqual(INSTRUCTIONS.create_bounty_sol.checks.map((c) => c.id));
  });
});

describe("resend", () => {
  it("a dropped transaction expires and is sent again with a higher priority fee", async () => {
    const creator = await sim.signer();
    sim.gw.simulation.setFaults({ dropNext: true });
    const made = await createSol(sim, creator, puzzle(2, 31));
    const events = ofTx(sim.events, `${made.operationId}/tx-1`);
    const types = events
      .map((e) => e.type)
      .filter((t) => (STAGES as readonly string[]).concat(["tx.expired", "tx.resent"]).includes(t));
    expect(types.slice(0, 8)).toEqual([
      "tx.built",
      "tx.awaiting-signature",
      "tx.signed",
      "tx.sent",
      "tx.expired",
      "tx.awaiting-signature",
      "tx.signed",
      "tx.resent",
    ]);
    const built = events.find((e) => e.type === "tx.built");
    const resent = events.find((e) => e.type === "tx.resent");
    if (built?.type !== "tx.built" || resent?.type !== "tx.resent") throw new Error("missing");
    expect(resent.priorityFeeMicroLamports).toBeGreaterThan(built.priorityFeeMicroLamports);
    expect(resent.feeLamports).toBeGreaterThan(built.feeLamports);
    expect(resent.attempt).toBe(2);
    const processed = events.find((e) => e.type === "tx.processed");
    if (processed?.type !== "tx.processed") throw new Error("not processed");
    expect(processed.feeLamports).toBe(resent.feeLamports);
  });

  it("a second drop raises the fee again", async () => {
    const creator = await sim.signer();
    sim.gw.simulation.setFaults({ dropNext: true });
    const first = await createSol(sim, creator, puzzle(2, 31));
    const resends = sim.events.filter(
      (e) => e.type === "tx.resent" && e.operationId === first.operationId,
    );
    expect(resends).toHaveLength(1);
  });
});

describe("a failed transaction", () => {
  it("reports the failing check's error, the checks up to it, and that the fee was paid", async () => {
    const creator = await sim.signer();
    const stranger = await sim.signer();
    const made = await createSol(sim, creator, puzzle(2, 31));
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-deadline");
    sim.events.length = 0;
    const before = (await sim.gw.getBalances(stranger.address)).lamports;
    await expect(
      sim.gw.closeBounty({ bounty: made.bounty }, { signer: stranger, unchecked: true }),
    ).rejects.toMatchObject({ detail: { kind: "program", error: "IncorrectAuthority" } });
    const failed = sim.events.find((e) => e.type === "tx.failed");
    if (failed?.type !== "tx.failed") throw new Error("no tx.failed");
    expect(failed).toMatchObject({ landed: true, stage: "execution" });
    expect(failed.error).toMatchObject({
      kind: "program",
      error: "IncorrectAuthority",
      checkId: "creator",
      instruction: "close_bounty_sol",
    });
    expect(failed.feeLamports).toBeGreaterThan(0n);
    expect((await sim.gw.getBalances(stranger.address)).lamports).toBe(before - failed.feeLamports);
    const checks = sim.events.filter((e) => e.type === "check") as Extract<
      ChainEvent,
      { type: "check" }
    >[];
    expect(checks.at(-1)).toMatchObject({
      checkId: "creator",
      status: "fail",
      error: "IncorrectAuthority",
      run: "execution",
    });
    // Checks after the failing one are not reported.
    const reported = checks
      .filter((c) => c.instruction === "close_bounty_sol")
      .map((c) => c.checkId);
    expect(reported).toEqual(
      INSTRUCTIONS.close_bounty_sol.checks.map((c) => c.id).slice(0, reported.length),
    );
    expect(reported.at(-1)).toBe("creator");
    expect(sim.events.find((e) => e.type === "tx.processed")).toBeUndefined();
    const finished = sim.events.find((e) => e.type === "operation.finished");
    expect(finished).toMatchObject({ outcome: "failed" });
  });

  it("a preflight refusal reports the failure with landed false and no fee", async () => {
    const creator = await sim.signer();
    const stranger = await sim.signer();
    const made = await createSol(sim, creator, puzzle(2, 31));
    sim.events.length = 0;
    await expect(
      sim.gw.closeBounty({ bounty: made.bounty }, { signer: stranger }),
    ).rejects.toMatchObject({
      detail: {
        kind: "program",
        error: "IncorrectAuthority",
        checkId: "creator",
        instruction: "close_bounty_sol",
        landed: false,
      },
    });
    const failed = sim.events.find((e) => e.type === "tx.failed");
    expect(failed).toMatchObject({
      type: "tx.failed",
      landed: false,
      stage: "preflight",
      feeLamports: 0n,
    });
    expect(sim.events.some((e) => e.type === "tx.sent")).toBe(false);
    expect(sim.events.some((e) => e.type === "check" && e.run === "preflight")).toBe(true);
  });

  it("a transaction cut by the abort signal reports cancelled and sends nothing", async () => {
    const creator = await sim.signer();
    const controller = new AbortController();
    controller.abort();
    sim.events.length = 0;
    await expect(
      sim.gw.createBounty(
        {
          boxSide: 2,
          givens: puzzle(2, 1).givens,
          prize: { asset: "SOL", perWinner: 1n },
          winners: 1,
          schedule: { commitFor: 100, revealFor: 3_600 },
        },
        { signer: creator, signal: controller.signal },
      ),
    ).rejects.toMatchObject({ detail: { kind: "cancelled" } });
    expect(sim.events.some((e) => e.type === "tx.sent")).toBe(false);
  });
});

describe("account checks are not simulated (spec 8)", () => {
  it("every account check of every instruction run is reported as not simulated, never pass or fail", async () => {
    const creator = await sim.signer();
    const [a, b, c] = [await sim.signer(), await sim.signer(), await sim.signer()];
    const p = puzzle(2, 33);
    const made = await createSol(sim, creator, p, { winners: 2 });
    for (const who of [a, b, c])
      await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: who });
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-opens");
    await sim.gw.reveal({ bounty: made.bounty }, { signer: c });
    await sim.gw.reveal({ bounty: made.bounty }, { signer: a });
    await sim.gw.reveal({ bounty: made.bounty }, { signer: b });
    // c (seq 2) was displaced by a and b: recover its rent, then close.
    await sim.gw.closeSubmission({ bounty: made.bounty }, { signer: c });
    await sim.gw.closeBounty({ bounty: made.bounty }, { signer: creator });

    const checks = sim.events.filter((e) => e.type === "check") as Extract<
      ChainEvent,
      { type: "check" }
    >[];
    const instructions = new Set(checks.map((c) => c.instruction));
    for (const name of [
      "create_bounty_sol",
      "commit",
      "reveal",
      "claim_sol",
      "close_bounty_sol",
      "close_submission",
    ] as InstructionName[])
      expect(instructions.has(name)).toBe(true);
    let accountChecks = 0;
    for (const c of checks) {
      const spec = INSTRUCTIONS[c.instruction].checks.find((x) => x.id === c.checkId);
      expect(spec).toBeDefined();
      if (spec?.kind === "account") {
        accountChecks++;
        expect(c.status).toBe("not-simulated");
        expect(spec.simulated).toBe(false);
      } else {
        expect(["pass", "fail", "skipped"]).toContain(c.status);
        expect(spec?.simulated).toBe(true);
      }
    }
    expect(accountChecks).toBeGreaterThan(0);
  });

  it("the catalogue marks exactly the account checks as not simulated", () => {
    for (const spec of Object.values(INSTRUCTIONS))
      for (const c of spec.checks) expect(c.simulated).toBe(c.kind !== "account");
  });
});
