/**
 * The unit of an amount in the activity's words (spec 8 "Showing what happens on-chain"): a prize
 * in a token is named in that token, with its decimals, and never as SOL; a token whose decimals
 * are not known is named without an amount. Run on the simulation with a seeded token, and with
 * results given to the narrator directly for the endings the simulation does not produce.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { TokenAsset } from "../../src/chain/index.ts";
import {
  createActivityState,
  foldActivity,
  type OperationView,
  selectOperations,
} from "../../src/features/activity/model.ts";
import { narrate } from "../../src/features/activity/narrator.ts";
import { boot, createInput, puzzle, type Sim } from "../helpers/sim.ts";
import { ev, info, resetSeq } from "./helpers.ts";

let sim: Sim;
beforeEach(async () => {
  resetSeq();
  sim = await boot();
});
afterEach(() => sim.gw.dispose());

function lastLine(op: OperationView, symbols?: ReadonlyMap<string, string>): string {
  const entry = op.log[op.log.length - 1];
  if (!entry) throw new Error("no log");
  return narrate(entry, { op, msPerSlot: 400, ...(symbols ? { symbols } : {}) })?.text ?? "";
}

async function proveOn(prize: { asset: "SOL" } | { mint: string }, perWinner: bigint) {
  const creator = await sim.signer();
  const solver = await sim.signer();
  const p = puzzle(2, 31);
  const made = await sim.gw.createBounty(
    createInput(p, {
      mode: "proof",
      scheme: 1,
      schedule: { expiresIn: 3_600 },
      prize: { ...prize, perWinner } as never,
    }),
    { signer: creator },
  );
  await sim.gw.proveAndSubmit({ bounty: made.bounty, solution: p.solution }, { signer: solver });
  const state = foldActivity(createActivityState(), sim.events);
  const op = selectOperations(state, (o) => o.kind === "prove-and-submit")[0];
  if (!op) throw new Error("no prove operation");
  return op;
}

describe("a prize in a token", () => {
  it("is named in its token with its decimals, never as SOL (a seeded token of 6 decimals)", async () => {
    const asset = (await sim.gw.listAssets()).find(
      (a): a is TokenAsset => a.kind !== "sol" && a.decimals === 6,
    );
    if (!asset) throw new Error("no 6-decimal token seeded");
    const op = await proveOn({ mint: asset.mint }, 2_500_000n);
    const finished = op.log.at(-1)?.event;
    expect(finished).toMatchObject({ type: "operation.finished", outcome: "succeeded" });
    const text = lastLine(op, new Map([[asset.mint, asset.symbol]]));
    expect(text).toContain(`2.5 ${asset.symbol}`);
    expect(text).not.toMatch(/SOL/);
  });

  it("a SOL prize is still named in SOL", async () => {
    const op = await proveOn({ asset: "SOL" }, 100_000_000n);
    expect(lastLine(op)).toContain("0.1 SOL");
  });

  it("with decimals that are not known names the token and no amount", () => {
    const op = {
      id: "op-1",
      kind: "prove-and-submit",
      simulated: true,
      info: info("op-1", "prove-and-submit"),
      log: [] as never[],
    } as unknown as OperationView;
    const event = ev("op-1", "operation.finished", {
      kind: "prove-and-submit",
      outcome: "succeeded",
      error: null,
      result: {
        prize: 2_500_000n,
        transactions: 1,
        asset: "MintAddr1111111111111111111111111111111111",
        decimals: null,
      },
    });
    const withLog = { ...op, log: [{ event }] } as unknown as OperationView;
    const named = lastLine(
      withLog,
      new Map([["MintAddr1111111111111111111111111111111111", "ZEN"]]),
    );
    expect(named).toContain("an amount of ZEN");
    expect(named).not.toMatch(/SOL|2\.5|2500000/);
    const unnamed = lastLine(withLog);
    expect(unnamed).toMatch(/an amount of tokens of /);
    expect(unnamed).not.toMatch(/SOL|2\.5|2500000/);
  });
});
