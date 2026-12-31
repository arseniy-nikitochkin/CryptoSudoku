// A create of every scheme (spec 5.8, 7.2 "Compute limit", 15.16 "Cost") is sent exactly once and uses
// no more than the limit it was signed with: scheme 4 costs about 4,576 units more than the others,
// because the program reads its key, and a limit that left that out would have run out at the first
// signing and been sent again with twice the limit. LiteSVM, the devnet build, 4x4 and 9x9, every asset.

import { expect, it } from "vitest";
import type { ProgressReport } from "../../src/index.ts";
import { ASSET_KINDS } from "../support/svm/assets.ts";
import type { Side } from "../support/svm/boards.ts";
import { proofSetup } from "../support/svm/proof.ts";

for (const kind of ASSET_KINDS) {
  for (const scheme of [1, 2, 3, 4]) {
    for (const side of [2, 3] as Side[]) {
      it(`${kind} ${side * side}x${side * side}, scheme ${scheme}: one signing, and the compute used is within its limit`, async () => {
        const s = await proofSetup({ kind, side, scheme, winners: 1, solvers: 1, prover: null });
        const reports: ProgressReport[] = [];
        s.world.sent.length = 0;
        await s.creatorClient.sudokuBounty.createBounty(
          {
            board: s.board,
            prize: s.asset.prize(s.prize),
            winners: 1,
            schedule: { scheme, expiresIn: 7_200 },
            id: 2_000_009n,
          },
          { onProgress: (r) => reports.push(r) },
        );
        const signed = reports.filter((r) => r.type === "signed");
        expect(signed, "signed once").toHaveLength(1);
        expect(s.world.sent, "sent once").toHaveLength(1);
        const first = signed[0];
        const landed = reports.find((r) => r.type === "confirmed" || r.type === "finalized");
        if (
          first?.type !== "signed" ||
          landed === undefined ||
          !("computeUnitsConsumed" in landed)
        ) {
          throw new Error("the create did not land");
        }
        const used = Number(landed.computeUnitsConsumed);
        expect(used).toBeLessThan(first.computeUnitLimit);
        expect(first.computeUnitLimit).toBeLessThanOrEqual(1_400_000);
      }, 120_000);
    }
  }
}
