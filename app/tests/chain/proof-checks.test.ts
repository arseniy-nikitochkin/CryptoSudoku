/**
 * The simulated program's proof mode against spec 15.10: `submit_proof_sol`, `submit_proof_token` and
 * `close_winner_record` run at an exact chain time, each check made to fail on its own with the
 * error of 5.7, and the checks in the order of 15.10 so that the costly one (the proof) comes last.
 * The account checks (signer, writable, PDA, program ids, distinct accounts) cannot fail from the
 * app's own inputs and are shown as not simulated (spec 8), so they are not made to fail here.
 */

import type { Address } from "@solana/kit";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findWinnerRecordAddress } from "../../src/chain/addresses.ts";
import type { ErrorName } from "../../src/chain/program.ts";
import { INSTRUCTIONS } from "../../src/chain/program.ts";
import {
  closeWinnerRecordIx,
  submitProofIx,
  type TokenIxAccounts,
} from "../../src/chain/simulated/instructions.ts";
import { fundTokens } from "../../src/chain/simulated/seed.ts";
import { createStubProver, stubProofTag } from "../../src/chain/simulated/stub-prover.ts";
import type { SimBounty } from "../../src/chain/simulated/world.ts";
import { Direct } from "../helpers/direct.ts";
import { addMint, boot, puzzle, type Sim } from "../helpers/sim.ts";

const NOW = 1_800_000_000;
const EXPIRY = NOW + 7_200;
const PRIZE = 1_000_000n;
/** (128 + data length) * 6960 for the 75 bytes of a WinnerRecord (15.10). */
const RENT_RECORD = (128n + 75n) * 6_960n;
const FEE = 5_000n;

let sim: Sim;
let d: Direct;
beforeEach(async () => {
  sim = await boot();
  d = new Direct(sim);
});
afterEach(() => sim.gw.dispose());

const p4 = puzzle(2, 1);

interface Setup {
  bounty: Address;
  creator: Address;
  token: boolean;
  b: SimBounty;
}

async function proofBounty(
  over: { winners?: number; scheme?: number; token?: boolean; expiry?: number } = {},
): Promise<Setup> {
  const creator = await sim.signer();
  const mint = over.token ? addMint(sim, { program: "spl-token", symbol: "PROOFTOK" }) : undefined;
  if (mint) await fundTokens(sim.gw.world, sim.gw.clock, creator.address, mint, 1_000n * PRIZE);
  const { bounty } = await d.create({
    creator: creator.address,
    now: NOW,
    givens: p4.givens,
    winners: over.winners ?? 2,
    prize: PRIZE,
    mode: 1,
    scheme: over.scheme ?? 1,
    commitDeadline: 0,
    revealDeadline: over.expiry ?? EXPIRY,
    ...(mint ? { mint } : {}),
  });
  return {
    bounty,
    creator: creator.address,
    token: mint !== undefined,
    b: sim.gw.world.bounties.get(bounty) as SimBounty,
  };
}

/** The stub's proof for a wallet, as its prover makes it (15.3: bound to the wallet). */
async function proofFor(b: SimBounty, wallet: Address): Promise<Uint8Array> {
  const prover = createStubProver(b.scheme, { timeScale: 0 });
  return prover.prove({ givens: b.cells, solution: p4.solution, wallet });
}

async function submitIx(
  s: Setup,
  solver: Address,
  proof?: Uint8Array,
  over: { token?: TokenIxAccounts | null } = {},
) {
  const record = await findWinnerRecordAddress(s.bounty, solver);
  let token: TokenIxAccounts | null = null;
  if (over.token !== undefined) token = over.token;
  else if (s.token) {
    const mint = s.b.mint;
    const m = sim.gw.world.mints.get(mint);
    if (!m) throw new Error("no mint");
    token = await d.tokenAccounts(solver, s.bounty, m);
  }
  return submitProofIx({
    solver,
    bounty: s.bounty,
    record: record.address,
    recordBump: record.bump,
    proof: proof ?? (await proofFor(s.b, solver)),
    token,
    cost: { scheme: s.b.scheme, boxSide: s.b.boxSide },
  });
}

describe("the checks of submit_proof_* in the simulation (15.10)", () => {
  it("lists the checks in the order of 15.10, the proof last of those that read it", () => {
    const ids = INSTRUCTIONS.submit_proof_sol.checks.map((c) => c.id);
    const at = (id: string) => ids.indexOf(id);
    for (const id of [
      "asset",
      "mode",
      "open",
      "free-slot",
      "scheme",
      "record-address",
      "one-per-wallet",
      "verify",
    ])
      expect(at(id), id).toBeGreaterThanOrEqual(0);
    expect(at("mode")).toBeLessThan(at("open"));
    expect(at("open")).toBeLessThan(at("free-slot"));
    expect(at("free-slot")).toBeLessThan(at("scheme"));
    expect(at("scheme")).toBeLessThan(at("record-address"));
    expect(at("record-address")).toBeLessThan(at("one-per-wallet"));
    expect(at("one-per-wallet")).toBeLessThan(at("verify"));
    expect(at("asset")).toBeLessThan(at("mode"));
    const token = INSTRUCTIONS.submit_proof_token.checks.map((c) => c.id);
    expect(token.indexOf("destination-owner")).toBeLessThan(token.indexOf("verify"));
    expect(token.indexOf("one-per-wallet")).toBeLessThan(token.indexOf("destination-owner"));
  });

  it("maps each check to its error of 5.7", () => {
    const err = (id: string) =>
      INSTRUCTIONS.submit_proof_sol.checks.find((c) => c.id === id)?.error as ErrorName;
    expect(err("mode")).toBe("UnsupportedMode");
    expect(err("open")).toBe("BountyExpired");
    expect(err("free-slot")).toBe("BountyFull");
    expect(err("scheme")).toBe("UnsupportedScheme");
    expect(err("one-per-wallet")).toBe("AlreadyWon");
    expect(err("verify")).toBe("InvalidProof");
    expect(err("asset")).toBe("WrongAsset");
  });

  it("success: the solver is paid at once, the record is made, winners_len and claimed rise together, winners stay empty", async () => {
    const s = await proofBounty();
    const solver = await sim.signer();
    const before = sim.gw.world.lamports.get(solver.address) ?? 0n;
    d.succeeds(d.run([await submitIx(s, solver.address)], solver.address, NOW + 10));
    expect(s.b).toMatchObject({ winnersLen: 1, claimed: 1, commitCount: 0, winners: [] });
    const rec = await findWinnerRecordAddress(s.bounty, solver.address);
    expect(sim.gw.world.winnerRecords.get(rec.address)).toMatchObject({
      discriminator: 3,
      version: 1,
      bump: rec.bump,
      bounty: s.bounty,
      solver: solver.address,
      bountyCreatedSlot: s.b.createdSlot,
    });
    expect(sim.gw.world.lamports.get(solver.address)).toBe(before - FEE - RENT_RECORD + PRIZE);
  });

  it("success on a token bounty pays the prize in tokens and creates the record", async () => {
    const s = await proofBounty({ token: true });
    const solver = await sim.signer();
    const mint = sim.gw.world.mints.get(s.b.mint);
    if (!mint) throw new Error("no mint");
    // The solver's token account exists: the SDK creates it in the same transaction when missing.
    await fundTokens(sim.gw.world, sim.gw.clock, solver.address, mint, 1n);
    d.succeeds(d.run([await submitIx(s, solver.address)], solver.address, NOW + 10));
    const dest = (await d.tokenAccounts(solver.address, s.bounty, mint)).account;
    expect(sim.gw.world.tokenAccounts.get(dest)?.amount).toBe(PRIZE + 1n);
    expect(s.b).toMatchObject({ winnersLen: 1, claimed: 1 });
  });

  it("submit_proof_sol on an expiring bounty accepts the last second and refuses the expiry itself (BountyExpired)", async () => {
    const s = await proofBounty();
    const a = await sim.signer();
    const b = await sim.signer();
    d.succeeds(d.run([await submitIx(s, a.address)], a.address, EXPIRY - 1));
    d.fails(
      d.run([await submitIx(s, b.address)], b.address, EXPIRY),
      "submit_proof_sol",
      "BountyExpired",
      "open",
    );
    d.fails(
      d.run([await submitIx(s, b.address)], b.address, EXPIRY + 3_600),
      "submit_proof_sol",
      "BountyExpired",
      "open",
    );
  });

  it("refuses once refunded is set, even when the clock is inside the window (BountyExpired)", async () => {
    const s = await proofBounty();
    const a = await sim.signer();
    s.b.refunded = true;
    d.fails(
      d.run([await submitIx(s, a.address)], a.address, NOW + 10),
      "submit_proof_sol",
      "BountyExpired",
      "open",
    );
  });

  it("refuses when every winner slot is taken (BountyFull), and accepts while one is free", async () => {
    const s = await proofBounty({ winners: 2 });
    const [a, b, c] = [await sim.signer(), await sim.signer(), await sim.signer()];
    d.succeeds(d.run([await submitIx(s, a.address)], a.address, NOW + 10));
    d.succeeds(d.run([await submitIx(s, b.address)], b.address, NOW + 11));
    d.fails(
      d.run([await submitIx(s, c.address)], c.address, NOW + 12),
      "submit_proof_sol",
      "BountyFull",
      "free-slot",
    );
  });

  it("refuses a bounty whose scheme the program has no key for (UnsupportedScheme), as a revoked scheme", async () => {
    const s = await proofBounty();
    const a = await sim.signer();
    const proof = await proofFor(s.b, a.address);
    for (const scheme of [0, 4, 9, 65_001]) {
      s.b.scheme = scheme;
      d.fails(
        d.run([await submitIx(s, a.address, proof)], a.address, NOW + 10),
        "submit_proof_sol",
        "UnsupportedScheme",
        "scheme",
      );
    }
  });

  it("refuses a second win of one wallet on one bounty instance (AlreadyWon), never by proof bytes", async () => {
    const s = await proofBounty({ winners: 3 });
    const a = await sim.signer();
    const b = await sim.signer();
    const first = await proofFor(s.b, a.address);
    d.succeeds(d.run([await submitIx(s, a.address, first)], a.address, NOW + 10));
    // The same proof again, and another proof of the same statement: both by wallet.
    d.fails(
      d.run([await submitIx(s, a.address, first)], a.address, NOW + 11),
      "submit_proof_sol",
      "AlreadyWon",
      "one-per-wallet",
    );
    const other = await proofFor(s.b, a.address);
    expect([...other]).not.toEqual([...first]);
    d.fails(
      d.run([await submitIx(s, a.address, other)], a.address, NOW + 12),
      "submit_proof_sol",
      "AlreadyWon",
      "one-per-wallet",
    );
    // Another wallet is not affected.
    d.succeeds(d.run([await submitIx(s, b.address)], b.address, NOW + 13));
  });

  it("two submissions in one transaction: the second is refused and the whole transaction fails", async () => {
    const s = await proofBounty({ winners: 3 });
    const a = await sim.signer();
    const proof = await proofFor(s.b, a.address);
    d.fails(
      d.run(
        [await submitIx(s, a.address, proof), await submitIx(s, a.address, proof)],
        a.address,
        NOW + 10,
      ),
      "submit_proof_sol",
      "AlreadyWon",
      "one-per-wallet",
    );
  });

  it("a record left by an earlier instance of the bounty does not keep its wallet out, and is overwritten", async () => {
    const s = await proofBounty({ winners: 1 });
    const a = await sim.signer();
    d.succeeds(d.run([await submitIx(s, a.address)], a.address, NOW + 10));
    const rec = (await findWinnerRecordAddress(s.bounty, a.address)).address;
    const old = sim.gw.world.winnerRecords.get(rec);
    // The bounty is paid up, closed, and created again at the same address, in a later slot.
    d.succeeds(d.run([d.closeIx(s.creator, s.bounty)], s.creator, NOW + 20));
    expect(sim.gw.world.bounties.has(s.bounty)).toBe(false);
    expect(sim.gw.world.winnerRecords.has(rec)).toBe(true);
    const id = s.b.id;
    const again = await d.create({
      creator: s.creator,
      now: NOW + 30,
      givens: p4.givens,
      winners: 1,
      prize: PRIZE,
      mode: 1,
      scheme: 1,
      commitDeadline: 0,
      revealDeadline: NOW + 30 + 7_200,
      id,
    });
    expect(again.bounty).toBe(s.bounty);
    const fresh = sim.gw.world.bounties.get(s.bounty) as SimBounty;
    expect(fresh.createdSlot).toBeGreaterThan(old?.bountyCreatedSlot ?? 0);
    const out = d.run([await submitIx({ ...s, b: fresh }, a.address)], a.address, NOW + 40);
    d.succeeds(out);
    expect(sim.gw.world.winnerRecords.get(rec)?.bountyCreatedSlot).toBe(fresh.createdSlot);
  });

  it("refuses a proof made for another wallet, for other givens, for another scheme, or of no bytes (InvalidProof)", async () => {
    const s = await proofBounty();
    const a = await sim.signer();
    const stranger = await sim.signer();
    const forOther = await proofFor(s.b, stranger.address);
    const otherGivens = (() => {
      const g = new Uint8Array(s.b.cells);
      const i = g.indexOf(0);
      g[i] = 1;
      return stubProofTag(1, 2, g, a.address);
    })();
    const otherScheme = stubProofTag(2, 2, s.b.cells, a.address);
    for (const proof of [
      forOther,
      otherGivens,
      otherScheme,
      new Uint8Array(0),
      new Uint8Array(15),
    ]) {
      d.fails(
        d.run([await submitIx(s, a.address, proof)], a.address, NOW + 10),
        "submit_proof_sol",
        "InvalidProof",
        "verify",
      );
    }
    expect(s.b.winnersLen).toBe(0);
    // Control: the right proof lands.
    d.succeeds(d.run([await submitIx(s, a.address)], a.address, NOW + 11));
  });

  it("refuses a solver who cannot pay the record's rent, and moves nothing", async () => {
    const s = await proofBounty();
    const a = await sim.signer();
    const payer = a.address;
    const rec = (await findWinnerRecordAddress(s.bounty, payer)).address;
    d.fund(payer, FEE + RENT_RECORD - 1n);
    const out = d.run([await submitIx(s, payer)], payer, NOW + 10);
    expect(out.ok).toBe(false);
    expect(sim.gw.world.winnerRecords.has(rec)).toBe(false);
    expect(s.b.winnersLen).toBe(0);
    d.fund(payer, FEE + RENT_RECORD + 1n);
    d.succeeds(d.run([await submitIx(s, payer)], payer, NOW + 11));
  });

  it("a record address that already holds lamports is tolerated: only the missing rent is paid", async () => {
    const s = await proofBounty();
    const a = await sim.signer();
    const rec = (await findWinnerRecordAddress(s.bounty, a.address)).address;
    sim.gw.world.lamports.set(rec, 1_000n);
    const before = sim.gw.world.lamports.get(a.address) ?? 0n;
    d.succeeds(d.run([await submitIx(s, a.address)], a.address, NOW + 10));
    expect(sim.gw.world.lamports.get(rec)).toBe(RENT_RECORD);
    expect(sim.gw.world.lamports.get(a.address)).toBe(
      before - FEE - (RENT_RECORD - 1_000n) + PRIZE,
    );
  });

  describe("wrong asset and wrong mode", () => {
    it("submit_proof_token on a SOL bounty and submit_proof_sol on a token bounty are WrongAsset", async () => {
      const sol = await proofBounty();
      const tok = await proofBounty({ token: true });
      const a = await sim.signer();
      const mint = sim.gw.world.mints.get(tok.b.mint);
      if (!mint) throw new Error("no mint");
      const tokenAccounts = await d.tokenAccounts(a.address, sol.bounty, mint);
      d.fails(
        d.run(
          [await submitIx(sol, a.address, undefined, { token: tokenAccounts })],
          a.address,
          NOW + 10,
        ),
        "submit_proof_token",
        "WrongAsset",
        "asset",
      );
      d.fails(
        d.run([await submitIx(tok, a.address, undefined, { token: null })], a.address, NOW + 10),
        "submit_proof_sol",
        "WrongAsset",
        "asset",
      );
    });

    it("a commit-reveal bounty and a bounty of an unknown mode are UnsupportedMode", async () => {
      const creator = await sim.signer();
      const cr = await d.create({ creator: creator.address, now: NOW, givens: p4.givens });
      const a = await sim.signer();
      const crBounty = sim.gw.world.bounties.get(cr.bounty) as SimBounty;
      const record = await findWinnerRecordAddress(cr.bounty, a.address);
      const ix = submitProofIx({
        solver: a.address,
        bounty: cr.bounty,
        record: record.address,
        recordBump: record.bump,
        proof: new Uint8Array(192),
        token: null,
        cost: { scheme: 1, boxSide: 2 },
      });
      d.fails(d.run([ix], a.address, NOW + 10), "submit_proof_sol", "UnsupportedMode", "mode");
      for (const mode of [2, 3, 255]) {
        crBounty.mode = mode;
        d.fails(d.run([ix], a.address, NOW + 10), "submit_proof_sol", "UnsupportedMode", "mode");
      }
    });

    it("a bounty that is not there is refused before everything else", async () => {
      const s = await proofBounty();
      const a = await sim.signer();
      const ix = await submitIx(s, a.address);
      sim.gw.world.bounties.delete(s.bounty);
      d.fails(
        d.run([ix], a.address, NOW + 10),
        "submit_proof_sol",
        "InvalidAccountOwner",
        "bounty-exists",
      );
    });
  });

  describe("the order of 15.10: asset, mode, expiry, full, scheme, wallet, proof", () => {
    // Each case violates two checks, and the earlier one is the error.
    it("asset before mode", async () => {
      const s = await proofBounty();
      const a = await sim.signer();
      s.b.mode = 0;
      const mint = sim.gw.world.mints.get(
        addMint(sim, { program: "spl-token", symbol: "ORD" }).address,
      );
      if (!mint) throw new Error("no mint");
      const accounts = await d.tokenAccounts(a.address, s.bounty, mint);
      d.fails(
        d.run([await submitIx(s, a.address, undefined, { token: accounts })], a.address, NOW + 10),
        "submit_proof_token",
        "WrongAsset",
        "asset",
      );
    });

    it("mode before expiry", async () => {
      const s = await proofBounty();
      const a = await sim.signer();
      s.b.mode = 0;
      d.fails(
        d.run([await submitIx(s, a.address)], a.address, EXPIRY + 1),
        "submit_proof_sol",
        "UnsupportedMode",
        "mode",
      );
    });

    it("expiry before full", async () => {
      const s = await proofBounty({ winners: 1 });
      const a = await sim.signer();
      const b = await sim.signer();
      d.succeeds(d.run([await submitIx(s, a.address)], a.address, NOW + 10));
      d.fails(
        d.run([await submitIx(s, b.address)], b.address, EXPIRY),
        "submit_proof_sol",
        "BountyExpired",
        "open",
      );
    });

    it("full before scheme", async () => {
      const s = await proofBounty({ winners: 1 });
      const a = await sim.signer();
      const b = await sim.signer();
      d.succeeds(d.run([await submitIx(s, a.address)], a.address, NOW + 10));
      s.b.scheme = 0;
      d.fails(
        d.run([await submitIx(s, b.address, new Uint8Array(0))], b.address, NOW + 11),
        "submit_proof_sol",
        "BountyFull",
        "free-slot",
      );
    });

    it("scheme before wallet and proof", async () => {
      const s = await proofBounty({ winners: 3 });
      const a = await sim.signer();
      d.succeeds(d.run([await submitIx(s, a.address)], a.address, NOW + 10));
      s.b.scheme = 0;
      d.fails(
        d.run([await submitIx(s, a.address, new Uint8Array(0))], a.address, NOW + 11),
        "submit_proof_sol",
        "UnsupportedScheme",
        "scheme",
      );
    });

    it("wallet before proof: a wallet that has won, sending a bad proof, is AlreadyWon", async () => {
      const s = await proofBounty({ winners: 3 });
      const a = await sim.signer();
      d.succeeds(d.run([await submitIx(s, a.address)], a.address, NOW + 10));
      d.fails(
        d.run([await submitIx(s, a.address, new Uint8Array(0))], a.address, NOW + 11),
        "submit_proof_sol",
        "AlreadyWon",
        "one-per-wallet",
      );
    });

    it("the proof comes before the payment: a bad proof from a solver who cannot pay the rent is InvalidProof", async () => {
      const s = await proofBounty();
      const a = await sim.signer();
      d.fund(a.address, FEE + 1n);
      d.fails(
        d.run([await submitIx(s, a.address, new Uint8Array(0))], a.address, NOW + 10),
        "submit_proof_sol",
        "InvalidProof",
        "verify",
      );
    });
  });
});

describe("close_winner_record in the simulation (15.10)", () => {
  async function won(winners = 1) {
    const s = await proofBounty({ winners });
    const a = await sim.signer();
    d.succeeds(d.run([await submitIx(s, a.address)], a.address, NOW + 10));
    const rec = await findWinnerRecordAddress(s.bounty, a.address);
    const ix = () =>
      closeWinnerRecordIx({ solver: a.address, record: rec.address, bounty: s.bounty });
    return { s, a, rec, ix };
  }

  it("refuses while the bounty instance exists (CloseNotAllowed): the record is what keeps the wallet from winning again", async () => {
    const { s, a, rec, ix } = await won(3);
    d.fails(
      d.run([ix()], a.address, NOW + 20),
      "close_winner_record",
      "CloseNotAllowed",
      "bounty-gone",
    );
    expect(sim.gw.world.winnerRecords.has(rec.address)).toBe(true);
    // Also after the expiry, while the bounty is still not closed.
    d.fails(
      d.run([ix()], a.address, EXPIRY + 5),
      "close_winner_record",
      "CloseNotAllowed",
      "bounty-gone",
    );
    // And the wallet still cannot win again.
    d.fails(
      d.run([await submitIx(s, a.address)], a.address, NOW + 21),
      "submit_proof_sol",
      "AlreadyWon",
      "one-per-wallet",
    );
  });

  it("returns the whole rent to the solver once the bounty is closed", async () => {
    const { s, a, rec, ix } = await won();
    d.succeeds(d.run([d.closeIx(s.creator, s.bounty)], s.creator, NOW + 20));
    const before = sim.gw.world.lamports.get(a.address) ?? 0n;
    d.succeeds(d.run([ix()], a.address, NOW + 21));
    expect(sim.gw.world.winnerRecords.has(rec.address)).toBe(false);
    expect(sim.gw.world.lamports.get(rec.address) ?? 0n).toBe(0n);
    expect(sim.gw.world.lamports.get(a.address)).toBe(before - FEE + RENT_RECORD);
  });

  it("returns the rent when a bounty of another instance sits at the address", async () => {
    const { s, a, rec, ix } = await won();
    d.succeeds(d.run([d.closeIx(s.creator, s.bounty)], s.creator, NOW + 20));
    await d.create({
      creator: s.creator,
      now: NOW + 30,
      givens: p4.givens,
      winners: 1,
      prize: PRIZE,
      mode: 1,
      scheme: 1,
      commitDeadline: 0,
      revealDeadline: NOW + 30 + 7_200,
      id: s.b.id,
    });
    expect(sim.gw.world.bounties.has(s.bounty)).toBe(true);
    d.succeeds(d.run([ix()], a.address, NOW + 31));
    expect(sim.gw.world.winnerRecords.has(rec.address)).toBe(false);
  });

  it("refuses a record that does not exist (InvalidAccountOwner)", async () => {
    const { s, a, rec, ix } = await won();
    d.succeeds(d.run([d.closeIx(s.creator, s.bounty)], s.creator, NOW + 20));
    d.succeeds(d.run([ix()], a.address, NOW + 21));
    d.fails(
      d.run([ix()], a.address, NOW + 22),
      "close_winner_record",
      "InvalidAccountOwner",
      "record-exists",
    );
    void rec;
  });
});
