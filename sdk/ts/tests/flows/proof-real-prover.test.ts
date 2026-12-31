// The real provers end to end (spec 7.5, 15.12, 15.14): create a bounty of the scheme, `solve` with
// the prover as its own entry point makes it, in the calling thread (`{ worker: false }`), and the
// program on LiteSVM verifies the proof and pays. One test per scheme at least, for SOL and a token.

import type { Address } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { arkworksGroth16 } from "../../provers/arkworks/index.ts";
import { gnarkGroth16 } from "../../provers/gnark/index.ts";
import { AbortedError, type SolutionProver } from "../../src/index.ts";
import { rejectsWith } from "../support/svm/expect.ts";
import {
  api,
  createProofBounty,
  expectWin,
  PROOF_LENGTH,
  proofSetup,
  recordAddress,
} from "../support/svm/proof.ts";

const schemes: [string, number, () => SolutionProver][] = [
  ["arkworks", 1, () => arkworksGroth16({ worker: false })],
  ["gnark", 2, () => gnarkGroth16({ worker: false })],
];

for (const [name, scheme, make] of schemes) {
  describe(`${name} (scheme ${scheme}): the real prover in the call`, () => {
    it("4x4, SOL: proves, submits and is paid; the proof is 192 bytes and a second wallet can win with its own proof", async () => {
      const prover = make();
      expect(prover.scheme).toBe(scheme);
      const s = await proofSetup({ scheme, prover, winners: 2, solvers: 2 });
      const created = await createProofBounty(s);
      const reports: string[] = [];
      for (const i of [0, 1]) {
        const result = await api(s, i).solve(
          { bounty: created.bounty, solution: s.solution },
          { onProgress: (r) => reports.push(r.type) },
        );
        if (result?.mode !== "proof") throw new Error("expected proof mode");
        expect(result.scheme).toBe(scheme);
        expect(result.proofBytes).toBe(PROOF_LENGTH);
        expect(result.alreadyWon).toBe(false);
        expect(result.provingMs).toBeGreaterThan(0);
        expectWin(s, created, s.people[i]?.address as Address);
      }
      await s.ledger.check("both paid once");
      expect(reports.filter((t) => t === "proving")).toHaveLength(2);
      expect(reports.filter((t) => t === "proved")).toHaveLength(2);
      // The two proofs differ even for one statement shape: different wallets here, so also by statement.
      const proofs = s.spy
        .versions()
        .map((v) => Buffer.from(v.proof as Uint8Array).toString("hex"));
      expect(new Set(proofs).size).toBe(2);
      expect(
        await s.reader.sudokuBounty.listWinnerRecords({ bounty: created.bounty }),
      ).toHaveLength(2);
    });

    it("9x9, Token-2022: the token account is created and the proof of the larger board is accepted", async () => {
      const s = await proofSetup({
        scheme,
        prover: make(),
        side: 3,
        kind: "t22",
        winners: 1,
        solvers: 1,
      });
      const created = await createProofBounty(s, { winners: 1 });
      const result = await api(s, 0).solve({
        bounty: created.bounty,
        solution: s.solution,
      });
      expect(result?.mode).toBe("proof");
      expectWin(s, created, s.people[0]?.address as Address);
      await s.ledger.check("paid");
      expect(
        s.world.exists(await recordAddress(created.bounty, s.people[0]?.address as Address)),
      ).toBe(true);
    });

    it("a bounty of the other scheme is not won with this prover: ProverRequiredError, nothing sent", async () => {
      const other = scheme === 1 ? 2 : 1;
      const s = await proofSetup({ scheme: other, prover: make(), winners: 1, solvers: 1 });
      const created = await createProofBounty(s, { winners: 1 });
      await expect(
        api(s, 0).solve({ bounty: created.bounty, solution: s.solution }),
      ).rejects.toMatchObject({ kind: "prover-required" });
      expect(s.spy.sends).toHaveLength(0);
    });

    it("an abort during the proof ends the call: in the calling thread it takes effect once the proof is made, and nothing is sent", async () => {
      const s = await proofSetup({ scheme, prover: make(), winners: 1, solvers: 1 });
      const created = await createProofBounty(s, { winners: 1 });
      const controller = new AbortController();
      await rejectsWith(
        api(s, 0).solve(
          { bounty: created.bounty, solution: s.solution },
          {
            signal: controller.signal,
            onProgress(report) {
              if (report.type === "proving") controller.abort();
            },
          },
        ) as never,
        AbortedError,
      );
      expect(s.spy.sends).toHaveLength(0);
      await s.ledger.check("nothing moved");
    });
  });
}
