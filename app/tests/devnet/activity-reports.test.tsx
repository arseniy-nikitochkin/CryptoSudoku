/**
 * What the activity panel shows for a real network's progress reports (spec 8
 * "Showing what happens on-chain"): fields a real network does not report are
 * null (`computeUnits`, `lastValidSlot`, `winner`, a preflight the node did not
 * state) and are left out of the words, never printed as "null", "0" or "NaN".
 * The checks of a transaction that landed are marked as inferred from success.
 * The gateway is a fake devnet one that emits the reports itself.
 */

import { fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ev, info } from "../activity/helpers.ts";
import { act, until } from "../helpers/app.tsx";
import { actAs, openDevnet, teardownDevnet } from "../helpers/devnetApp.tsx";
import { createFakeDevnet, type FakeDevnet, SOLVER } from "../helpers/fakeDevnet.ts";

afterEach(teardownDevnet);

const SIG = "3Xw9999999999999999999999999999999999999999999999999999999999999999999999999999999999";
const SIG2 =
  "2Vu8888888888888888888888888888888888888888888888888888888888888888888888888888888888";
const real = { simulated: false };
const actor = { address: SOLVER, role: "user" as const, signerKind: "wallet" as const, name: null };

function emitReveal(
  fake: FakeDevnet,
  result: Record<string, unknown>,
  extra: () => void = () => {},
  computeUnits: number | null = null,
) {
  const id = "op-reveal";
  const tx = `${id}-tx`;
  fake.emit(
    ev(id, "operation.started", {
      ...real,
      operation: info(id, "reveal", { actor, bounty: null }),
    }),
  );
  fake.emit(
    ev(id, "tx.awaiting-signature", {
      ...real,
      txId: tx,
      attempt: 1,
      signer: SOLVER,
      signerKind: "wallet",
    }),
  );
  fake.emit(ev(id, "tx.signed", { ...real, txId: tx, attempt: 1, signature: SIG }));
  fake.emit(
    ev(id, "tx.sent", { ...real, txId: tx, attempt: 1, signature: SIG, preflight: "unknown" }),
  );
  extra();
  fake.emit(
    ev(id, "tx.processed", {
      ...real,
      txId: tx,
      signature: SIG2,
      landedSlot: 4_321,
      computeUnits,
      feeLamports: 5_000n,
    }),
  );
  fake.emit(ev(id, "tx.confirmed", { ...real, txId: tx, signature: SIG2, landedSlot: 4_321 }));
  fake.emit(ev(id, "tx.finalized", { ...real, txId: tx, signature: SIG2, landedSlot: 4_321 }));
  fake.emit(
    ev(id, "operation.finished", {
      ...real,
      kind: "reveal",
      outcome: "succeeded",
      error: null,
      result,
    }),
  );
}

async function openPanel(fake: FakeDevnet) {
  await openDevnet("/bounties", { fake });
  await actAs(SOLVER);
  // The dock follows the gateway once it has loaded.
  await until(() => expect(document.querySelector("[data-network-note=Devnet]")).not.toBeNull());
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /^Activity/ }));
  });
  await until(() =>
    expect(document.querySelector("aside[aria-label='Chain activity']")).not.toBeNull(),
  );
}

const op = () => document.querySelector("[data-operation]") as HTMLElement;
const NO_JUNK = /\bnull\b|undefined|NaN|slot 0\b/;

describe("control: the same reports with the fields present", () => {
  it("compute units and the last valid slot are told when they are reported", async () => {
    const fake = createFakeDevnet();
    await openPanel(fake);
    await act(async () => {
      emitReveal(
        fake,
        { winner: true, seq: 0 },
        () => {
          const id = "op-reveal";
          const tx = `${id}-tx`;
          fake.emit(
            ev(id, "tx.expired", {
              ...real,
              txId: tx,
              attempt: 1,
              signature: SIG,
              lastValidSlot: 4_300,
            }),
          );
          fake.emit(
            ev(id, "tx.resent", {
              ...real,
              txId: tx,
              attempt: 2,
              signature: SIG2,
              priorityFeeMicroLamports: 2_000,
              feeLamports: 6_000n,
              lastValidSlot: 4_400,
              reason: "expired",
            }),
          );
        },
        151_000,
      );
    });
    await until(() => expect(op()).not.toBeNull());
    const said = op().textContent ?? "";
    expect(said).toMatch(/151,000 compute units/);
    expect(said).toMatch(/valid to slot/i);
  });
});

describe("reports with fields a real network does not give", () => {
  it("a landed transaction with no compute units is told without them, and the preflight is not claimed", async () => {
    const fake = createFakeDevnet();
    await openPanel(fake);
    await act(async () => {
      emitReveal(fake, { winner: true, seq: 0 });
    });
    await until(() => expect(op()).not.toBeNull());
    const said = op().textContent ?? "";
    expect(said).not.toMatch(NO_JUNK);
    expect(said).not.toMatch(/compute units/i);
    expect(said).toMatch(/landed in slot/i);
    expect(said).not.toMatch(/preflight simulation ran it first and found no error/i);
  });

  it("a resend whose last valid slot is not reported says it was sent, not 'valid to slot'", async () => {
    const fake = createFakeDevnet();
    await openPanel(fake);
    await act(async () => {
      emitReveal(fake, { winner: true, seq: 0 }, () => {
        const id = "op-reveal";
        const tx = `${id}-tx`;
        fake.emit(
          ev(id, "tx.expired", {
            ...real,
            txId: tx,
            attempt: 1,
            signature: SIG,
            lastValidSlot: null,
          }),
        );
        fake.emit(
          ev(id, "tx.resent", {
            ...real,
            txId: tx,
            attempt: 2,
            signature: SIG2,
            priorityFeeMicroLamports: 2_000,
            feeLamports: 6_000n,
            lastValidSlot: null,
            reason: "expired",
          }),
        );
      });
    });
    await until(() => expect(op()).not.toBeNull());
    const said = op().textContent ?? "";
    expect(said).not.toMatch(NO_JUNK);
    expect(said).not.toMatch(/valid to slot/i);
  });

  it("a reveal that finished with no known winner does not say it is among the winners", async () => {
    const fake = createFakeDevnet();
    await openPanel(fake);
    await act(async () => {
      emitReveal(fake, { winner: null, seq: null });
    });
    await until(() => expect(op()).not.toBeNull());
    const said = op().textContent ?? "";
    expect(said).not.toMatch(NO_JUNK);
    expect(said).not.toMatch(/in the winners list|among the winners\./i);
    expect(said).toMatch(/not known/i);
  });
});
