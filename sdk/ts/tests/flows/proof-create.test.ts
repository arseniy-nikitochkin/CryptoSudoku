// Creating a proof-mode bounty through the SDK (spec 7.5 "Creating", 15.10 "Creation", 6 row 27):
// the schedule that makes the bounty, the limits of `expiresIn` and `expiresAt`, a scheme the SDK
// or the program does not know, and a create against the build that has no scheme.

import { describe, expect, it } from "vitest";
import {
  hours,
  InvalidScheduleError,
  MAX_SCHEDULE,
  MIN_EXPIRES_IN,
  MIN_PROOF_WINDOW,
  PROOF_SCHEMES,
  TransactionFailedError,
  UnsupportedSchemeError,
} from "../../src/index.ts";
import { board } from "../support/svm/boards.ts";
import { rejectsWith } from "../support/svm/expect.ts";
import { createProofBounty, EXPIRES_IN, EXPIRY, proofSetup, spyOn } from "../support/svm/proof.ts";
import { NOW } from "../support/svm/world.ts";

const NOW_N = Number(NOW);

/** The mode byte and the scheme (a little-endian u16) of a Bounty account's bytes. */
function modeAndScheme(data: Uint8Array): [number, number] {
  return [data[9] as number, (data[10] as number) | ((data[11] as number) << 8)];
}

describe("create with { scheme, expiresIn }", () => {
  for (const scheme of [1, 2]) {
    it(`scheme ${scheme}: a proof-mode bounty whose expiry is the clock plus expiresIn and whose commit deadline is 0`, async () => {
      const s = await proofSetup({ scheme });
      const created = await s.creatorClient.sudokuBounty.createBounty({
        board: s.board,
        prize: s.asset.prize(s.prize),
        winners: 3,
        schedule: { scheme, expiresIn: hours(2) },
      });
      expect(created.mode).toBe("proof");
      expect(created.scheme).toBe(scheme);
      expect(created.commitDeadline).toBe(0);
      expect(created.revealDeadline).toBe(NOW_N + hours(2));
      const data = s.world.dataOf(created.bounty);
      expect(modeAndScheme(data)).toEqual([1, scheme]);
      const status = await s.reader.sudokuBounty.getStatus(created.bounty);
      expect(status.mode).toBe("proof");
      if (status.mode !== "proof") throw new Error("unreachable");
      expect(status.scheme).toBe(scheme);
      expect(status.expiry).toBe(NOW_N + 7_200);
      expect(status.account.commitDeadline).toBe(0);
      expect(status.account.revealDeadline).toBe(NOW_N + 7_200);
      expect(status.phase).toBe("open");
    });
  }

  it("a relative expiry follows the chain's clock at the signature, not the local one", async () => {
    const s = await proofSetup();
    s.world.setUnix(NOW + 5_000n);
    const created = await s.creatorClient.sudokuBounty.createBounty({
      board: s.board,
      prize: s.asset.prize(s.prize),
      winners: 1,
      schedule: { scheme: 1, expiresIn: EXPIRES_IN },
    });
    expect(created.revealDeadline).toBe(NOW_N + 5_000 + EXPIRES_IN);
  });

  it("a token bounty takes the proof-mode schedule too, and the vault holds the deposit", async () => {
    const s = await proofSetup({ kind: "spl" });
    const created = await createProofBounty(s, { winners: 2 });
    expect(created.mode).toBe("proof");
    expect(s.world.tokenBalance(created.vault as never)).toBe(s.prize * 2n);
  });

  it("expiresIn of MIN_EXPIRES_IN (MIN_PROOF_WINDOW plus 30) lands; one second less fails before anything is sent", async () => {
    expect(MIN_EXPIRES_IN).toBe(MIN_PROOF_WINDOW + 30);
    expect(MIN_PROOF_WINDOW).toBe(3_600);
    const s = await proofSetup();
    const make = (expiresIn: number) =>
      s.creatorClient.sudokuBounty.createBounty({
        board: s.board,
        prize: s.asset.prize(s.prize),
        winners: 1,
        schedule: { scheme: 1, expiresIn },
      });
    s.world.sent.length = 0;
    const e = await rejectsWith(make(MIN_EXPIRES_IN - 1), InvalidScheduleError);
    expect(e.message).toContain(String(MIN_EXPIRES_IN));
    expect(s.world.sent).toHaveLength(0);
    const ok = await make(MIN_EXPIRES_IN);
    expect(ok.revealDeadline).toBe(NOW_N + MIN_EXPIRES_IN);
    expect(s.world.sent.length).toBeGreaterThan(0);
  });

  it("expiresIn that is not a whole number of seconds, or is negative, is refused", async () => {
    const s = await proofSetup();
    for (const expiresIn of [7_200.5, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      await rejectsWith(
        s.creatorClient.sudokuBounty.createBounty({
          board: s.board,
          prize: s.asset.prize(s.prize),
          winners: 1,
          schedule: { scheme: 1, expiresIn },
        }),
        InvalidScheduleError,
        String(expiresIn),
      );
    }
    expect(s.world.sent).toHaveLength(0);
  });

  it("a proof-mode schedule with neither expiresIn nor expiresAt is refused", async () => {
    const s = await proofSetup();
    await rejectsWith(
      s.creatorClient.sudokuBounty.createBounty({
        board: s.board,
        prize: s.asset.prize(s.prize),
        winners: 1,
        schedule: { scheme: 1 } as never,
      }),
      InvalidScheduleError,
    );
    expect(s.world.sent).toHaveLength(0);
  });
});

describe("create with { scheme, expiresAt }", () => {
  async function make(s: Awaited<ReturnType<typeof proofSetup>>, expiresAt: number) {
    return s.creatorClient.sudokuBounty.createBounty({
      board: s.board,
      prize: s.asset.prize(s.prize),
      winners: 1,
      schedule: { scheme: 1, expiresAt },
    });
  }

  it("a fixed expiry is stored as it is given", async () => {
    const s = await proofSetup();
    const created = await make(s, EXPIRY + 123);
    expect(created.revealDeadline).toBe(EXPIRY + 123);
    expect(created.commitDeadline).toBe(0);
    const status = await s.reader.sudokuBounty.getStatus(created.bounty);
    expect(status.mode === "proof" && status.expiry).toBe(EXPIRY + 123);
  });

  it("the limits: the clock plus MIN_PROOF_WINDOW lands, a second less is refused; the clock plus a year lands, a second more is refused", async () => {
    const s = await proofSetup();
    s.world.sent.length = 0;
    await rejectsWith(make(s, NOW_N + MIN_PROOF_WINDOW - 1), InvalidScheduleError, "min - 1");
    await rejectsWith(make(s, NOW_N + MAX_SCHEDULE + 1), InvalidScheduleError, "max + 1");
    await rejectsWith(make(s, 0), InvalidScheduleError, "zero");
    expect(s.world.sent).toHaveLength(0);
    const low = await make(s, NOW_N + MIN_PROOF_WINDOW);
    expect(low.revealDeadline).toBe(NOW_N + MIN_PROOF_WINDOW);
    const sixtyFive = await s.creatorClient.sudokuBounty.createBounty({
      board: s.board,
      prize: s.asset.prize(s.prize),
      winners: 1,
      schedule: { scheme: 1, expiresAt: NOW_N + MAX_SCHEDULE },
    });
    expect(sixtyFive.revealDeadline).toBe(NOW_N + MAX_SCHEDULE);
    expect(MAX_SCHEDULE).toBe(365 * 86_400);
  });

  it("a fractional or unsafe expiry is refused", async () => {
    const s = await proofSetup();
    for (const at of [EXPIRY + 0.5, Number.MAX_SAFE_INTEGER + 2, -5]) {
      await rejectsWith(make(s, at), InvalidScheduleError, String(at));
    }
    expect(s.world.sent).toHaveLength(0);
  });
});

describe("a scheme the SDK or the program does not know", () => {
  it("an id that is not in the table is refused before anything is sent, with its own error", async () => {
    const s = await proofSetup();
    for (const scheme of [0, 6, 99, 65_002, 65_003, 65_535, 65_536, -1, 1.5]) {
      s.world.sent.length = 0;
      const e = await rejectsWith(
        s.creatorClient.sudokuBounty.createBounty({
          board: s.board,
          prize: s.asset.prize(s.prize),
          winners: 1,
          schedule: { scheme, expiresIn: EXPIRES_IN },
        }),
        UnsupportedSchemeError,
        String(scheme),
      );
      expect(e.reason, String(scheme)).toBe("unknown");
      expect(e.scheme).toBe(scheme);
      expect(s.world.sent, String(scheme)).toHaveLength(0);
    }
  });

  it("the table has the five schemes of spec 15.2: 1 to 3 for every board size from a one-party setup, 4 for 4x4 and 9x9 from a public ceremony, 5 for 4x4 with no key, uploaded", () => {
    expect(PROOF_SCHEMES.map((x) => x.id)).toEqual([1, 2, 3, 4, 5]);
    for (const scheme of PROOF_SCHEMES.filter((x) => x.id <= 3)) {
      expect([...scheme.boxSides]).toEqual([2, 3, 4]);
      expect(scheme.onePartySetup).toBe(true);
      expect(scheme.uploaded).toBe(false);
    }
    const plonk = PROOF_SCHEMES.find((x) => x.id === 4);
    expect(plonk?.name).toBe("PLONK over BLS12-381, gnark");
    expect([...(plonk?.boxSides ?? [])]).toEqual([2, 3]);
    expect(plonk?.onePartySetup).toBe(false);
    expect(plonk?.uploaded).toBe(false);
    const stark = PROOF_SCHEMES.find((x) => x.id === 5);
    expect(stark?.name).toBe("STARK with hashes only, Plonky3");
    expect([...(stark?.boxSides ?? [])]).toEqual([2]);
    expect(stark?.onePartySetup).toBe(false);
    expect(stark?.uploaded).toBe(true);
  });

  it("scheme 5 on a 9x9 or a 16x16 board is refused as having no key for it (15.17), before anything is sent", async () => {
    const s = await proofSetup();
    for (const side of [3, 4] as const) {
      s.world.sent.length = 0;
      const e = await rejectsWith(
        s.creatorClient.sudokuBounty.createBounty({
          board: board(side),
          prize: s.asset.prize(s.prize),
          winners: 1,
          schedule: { scheme: 5, expiresIn: EXPIRES_IN },
        }),
        UnsupportedSchemeError,
        String(side),
      );
      expect(e.reason).toBe("board-size");
      expect(e.scheme).toBe(5);
      expect(e.boxSide).toBe(side);
      expect(s.world.sent).toHaveLength(0);
    }
  });

  it("scheme 4 on a 16x16 board is refused as having no key for it (15.16), before anything is sent", async () => {
    const s = await proofSetup();
    const e = await rejectsWith(
      s.creatorClient.sudokuBounty.createBounty({
        board: board(4),
        prize: s.asset.prize(s.prize),
        winners: 1,
        schedule: { scheme: 4, expiresIn: EXPIRES_IN },
      }),
      UnsupportedSchemeError,
    );
    expect(e.reason).toBe("board-size");
    expect(e.scheme).toBe(4);
    expect(e.boxSide).toBe(4);
    expect(s.world.sent).toHaveLength(0);
  });

  it("a scheme without keys for the board size is refused as such, before anything is sent", async () => {
    const s = await proofSetup();
    // The table is a plain array: add a scheme that has no key for 3x3 boards, and take it out again.
    const extra = {
      id: 77,
      name: "test",
      boxSides: [2] as const,
      onePartySetup: false,
      uploaded: false,
    };
    (PROOF_SCHEMES as unknown as (typeof extra)[]).push(extra);
    try {
      const e = await rejectsWith(
        s.creatorClient.sudokuBounty.createBounty({
          board: board(3),
          prize: s.asset.prize(s.prize),
          winners: 1,
          schedule: { scheme: 77, expiresIn: EXPIRES_IN },
        }),
        UnsupportedSchemeError,
      );
      expect(e.reason).toBe("board-size");
      expect(e.boxSide).toBe(3);
      expect(s.world.sent).toHaveLength(0);
    } finally {
      (PROOF_SCHEMES as unknown as unknown[]).pop();
    }
    expect(PROOF_SCHEMES).toHaveLength(5);
  });
});

describe("create against the build that has no scheme", () => {
  it("the SDK sends it, the program answers UnsupportedScheme, and no Bounty exists", async () => {
    const s = await proofSetup({ build: "plain" });
    const e = await rejectsWith(
      s.creatorClient.sudokuBounty.createBounty({
        board: s.board,
        prize: s.asset.prize(s.prize),
        winners: 1,
        schedule: { scheme: 1, expiresIn: EXPIRES_IN },
        id: 5n,
      }),
      TransactionFailedError,
    );
    expect(e.programError).toEqual({ name: "UnsupportedScheme", code: 6032 });
    expect(await s.reader.sudokuBounty.listBounties()).toEqual([]);
  });

  it("the same build still creates a commit-reveal bounty", async () => {
    const s = await proofSetup({ build: "plain" });
    const created = await s.creatorClient.sudokuBounty.createBounty({
      board: s.board,
      prize: s.asset.prize(s.prize),
      winners: 1,
      schedule: { commitFor: 600, revealFor: 7_200 },
    });
    expect(created.mode).toBe("commit-reveal");
  });
});

describe("a signed create is no longer resent once the clock is within MIN_PROOF_WINDOW of the expiry", () => {
  async function dropFirstSend(expiresAt: number, moveClockBy: bigint) {
    const s = await proofSetup();
    const spy = spyOn(s.world.transport);
    const client = s.world.client(s.creator, { transport: spy.transport });
    spy.onSend = async (version) => {
      if (version > 0) return undefined;
      // The first version never reaches the chain; the clock moves on.
      s.world.setUnix(NOW + moveClockBy);
      return "drop";
    };
    const outcome = await client.sudokuBounty
      .createBounty({
        board: s.board,
        prize: s.asset.prize(s.prize),
        winners: 1,
        schedule: { scheme: 1, expiresAt },
        id: 77n,
      })
      .then(
        (created) => ({ created, error: null }),
        (error: unknown) => ({ created: null, error }),
      );
    return { s, spy, outcome };
  }

  it("control: with the expiry far away the dropped version is resent unchanged, and the create lands", async () => {
    const { spy, outcome } = await dropFirstSend(NOW_N + 3 * MIN_PROOF_WINDOW, 5n);
    expect(outcome.error).toBeNull();
    const resends = spy.sends.filter((send) => !send.first);
    expect(resends.length).toBeGreaterThan(0);
  });

  it("with the clock less than MIN_PROOF_WINDOW before the expiry it is not resent", async () => {
    // Signed at NOW with the expiry MIN_PROOF_WINDOW + 5 away; after 10 seconds it is 3595 away.
    const { spy, outcome } = await dropFirstSend(NOW_N + MIN_PROOF_WINDOW + 5, 10n);
    expect(spy.sends.filter((send) => !send.first)).toHaveLength(0);
    // A new signature recomputes the schedule against the new clock, which this expiry no longer fits.
    expect(outcome.error).toBeInstanceOf(InvalidScheduleError);
  });
});
