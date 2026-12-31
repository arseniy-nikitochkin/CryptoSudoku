// The compute limit per scheme (spec 7.2 "Compute limit", 15.16 "Cost"): scheme 4 costs far more than
// the Groth16 schemes, so its `submit_proof_*` is sized by the bounty's scheme. Schemes 1 to 3 keep the
// limits they had; scheme 4 is above them for each board size, for SOL and every token variant, and
// below the 1.4 million of a transaction. The exact extra is a constant in one place
// (`tests/support/plonk-units.ts`) from the rows of `docs/compute.md`.

import { getBountyDecoder, getBountyEncoder } from "@sudoku-bounty/client";
import { describe, expect, it } from "vitest";
import { computeUnitLimit, type TokenVariant } from "../../src/fees.ts";
import type { ProgressReport } from "../../src/index.ts";
import {
  DOCS_PLONK_SUBMIT_SOL,
  PLONK_EXTRA_UNITS,
  PLONK_VERIFIER_ALONE_UNITS,
} from "../support/plonk-units.ts";
import { ASSET_KINDS } from "../support/svm/assets.ts";
import {
  api,
  createProofBounty,
  type ProofSetup,
  proofSetup,
  stubProver,
} from "../support/svm/proof.ts";
import { PROGRAM_ID } from "../support/svm/world.ts";

const MAX_TRANSACTION_UNITS = 1_400_000;
const VARIANTS: readonly TokenVariant[] = ["spl-token", "token-2022", "token-2022-extensions"];

const solLimit = (boxSide: 2 | 3 | 4, scheme: number) =>
  computeUnitLimit({
    instructions: [{ name: "submitProofSol", boxSide, scheme }],
    searchBumps: [255],
    tokenAccountsCreated: [],
  });
const tokenLimit = (boxSide: 2 | 3 | 4, token: TokenVariant, scheme: number) =>
  computeUnitLimit({
    instructions: [{ name: "submitProofToken", boxSide, token, scheme }],
    searchBumps: [255],
    tokenAccountsCreated: [],
  });

/** The limits of the Groth16 schemes before scheme 4 existed: the same formula, pinned as numbers. */
const BEFORE = {
  sol: { 2: 102_080, 3: 113_410 },
  "spl-token": { 2: 103_840, 3: 115_170 },
  "token-2022": { 2: 105_930, 3: 117_260 },
  "token-2022-extensions": { 2: 108_790, 3: 120_010 },
} as const;

describe("the limit of submit_proof_* by scheme", () => {
  it("schemes 1, 2 and 3 keep the limits they had, SOL and every token variant", () => {
    for (const side of [2, 3] as const) {
      for (const scheme of [1, 2, 3]) {
        expect(solLimit(side, scheme), `sol ${side} ${scheme}`).toBe(BEFORE.sol[side]);
        for (const variant of VARIANTS) {
          expect(tokenLimit(side, variant, scheme), `${variant} ${side} ${scheme}`).toBe(
            BEFORE[variant][side],
          );
        }
      }
    }
  });

  it("scheme 4 is above every other scheme for the same board size, SOL and every token variant", () => {
    for (const side of [2, 3] as const) {
      for (const scheme of [1, 2, 3]) {
        expect(solLimit(side, 4)).toBeGreaterThan(solLimit(side, scheme));
        for (const variant of VARIANTS) {
          expect(tokenLimit(side, variant, 4)).toBeGreaterThan(tokenLimit(side, variant, scheme));
        }
      }
    }
  });

  it("scheme 4 covers at least the verifier alone, as spec 15.16 measured it, and leaves room in 1.4 million", () => {
    for (const side of [2, 3] as const) {
      const limits = [solLimit(side, 4), ...VARIANTS.map((v) => tokenLimit(side, v, 4))];
      for (const limit of limits) {
        expect(limit).toBeGreaterThan(PLONK_VERIFIER_ALONE_UNITS[side]);
        expect(limit).toBeLessThan(MAX_TRANSACTION_UNITS);
      }
    }
  });

  it("scheme 4 covers the measured row of docs/compute.md for submit_proof_sol, with the budget, the record and the 10% margin", () => {
    for (const side of [2, 3] as const) {
      const floor = Math.ceil(((DOCS_PLONK_SUBMIT_SOL[side] + 300 + 2_300) * 11) / 10);
      expect(solLimit(side, 4)).toBeGreaterThanOrEqual(floor);
      // And not by more than the variation by proof, a few thousand units with the margin.
      expect(solLimit(side, 4)).toBeLessThan(floor + 8_000);
    }
  });

  it("scheme 4 on 9x9 is above scheme 4 on 4x4, and the token variants are ordered as for Groth16", () => {
    expect(solLimit(3, 4)).toBeGreaterThan(solLimit(2, 4));
    for (const side of [2, 3] as const) {
      expect(tokenLimit(side, "spl-token", 4)).toBeGreaterThan(solLimit(side, 4));
      expect(tokenLimit(side, "token-2022", 4)).toBeGreaterThan(tokenLimit(side, "spl-token", 4));
      expect(tokenLimit(side, "token-2022-extensions", 4)).toBeGreaterThan(
        tokenLimit(side, "token-2022", 4),
      );
    }
  });

  it("a create is sized the same for schemes 1 to 3 and for commit-reveal, and scheme 4 adds the cost of reading its key", () => {
    for (const name of ["createBountySol", "createBountyToken"] as const) {
      for (const boxSide of [2, 3] as const) {
        const make = (scheme?: number) =>
          computeUnitLimit({
            instructions: [{ name, boxSide, scheme }],
            searchBumps: [255],
            tokenAccountsCreated: [],
          });
        for (const scheme of [1, 2, 3]) expect(make(scheme), `${name} ${scheme}`).toBe(make());
        const delta = make(4) - make();
        // Measured 4,576 (docs/compute.md); the SDK adds 4,700 and the 10% margin.
        expect(delta).toBeGreaterThanOrEqual(Math.ceil(4_576 * 1.1));
        expect(delta).toBeLessThanOrEqual(Math.ceil(4_700 * 1.1) + 1);
      }
    }
  });

  it("a claim is not sized by a scheme: it is a type error, and nothing at run time", () => {
    const withScheme = computeUnitLimit({
      // @ts-expect-error scheme is not allowed on an instruction that does not depend on it
      instructions: [{ name: "claimSol", boxSide: 3, scheme: 4 }],
      searchBumps: [255],
      tokenAccountsCreated: [],
    });
    const plain = computeUnitLimit({
      instructions: [{ name: "claimSol", boxSide: 3 }],
      searchBumps: [255],
      tokenAccountsCreated: [],
    });
    expect(withScheme).toBe(plain);
  });

  it("a submit without a scheme is a type error: the scheme is required", () => {
    computeUnitLimit({
      // @ts-expect-error submitProofSol needs the bounty's scheme
      instructions: [{ name: "submitProofSol", boxSide: 2 }],
      searchBumps: [255],
      tokenAccountsCreated: [],
    });
    computeUnitLimit({
      // @ts-expect-error submitProofToken needs the bounty's scheme
      instructions: [{ name: "submitProofToken", boxSide: 2, token: "spl-token" }],
      searchBumps: [255],
      tokenAccountsCreated: [],
    });
  });

  it("the extra is the constant of tests/support/plonk-units.ts, in the limit with the 10% margin", () => {
    for (const side of [2, 3] as const) {
      const extra = PLONK_EXTRA_UNITS[side];
      const delta = solLimit(side, 4) - solLimit(side, 1);
      expect(Math.abs(delta - Math.ceil(extra * 1.1))).toBeLessThanOrEqual(1);
      for (const variant of VARIANTS) {
        const d = tokenLimit(side, variant, 4) - tokenLimit(side, variant, 1);
        expect(Math.abs(d - Math.ceil(extra * 1.1))).toBeLessThanOrEqual(1);
      }
    }
  });
});

/** Sets the scheme of the Bounty in the world, keeping its lamports. */
function setScheme(
  s: ProofSetup,
  bounty: Parameters<ProofSetup["world"]["dataOf"]>[0],
  scheme: number,
) {
  const data = s.world.dataOf(bounty);
  const decoded = getBountyDecoder().decode(data);
  const extra = s.world.lamportsOf(bounty) - s.world.rent(data.length);
  s.world.setRaw(
    bounty,
    PROGRAM_ID,
    new Uint8Array(getBountyEncoder().encode({ ...decoded, scheme })),
    extra,
  );
}

/** The compute limit the SDK signed with in the last `signed` report. */
function signedLimit(reports: readonly ProgressReport[]): number {
  const signed = reports.filter((r) => r.type === "signed");
  const last = signed[signed.length - 1];
  if (last === undefined || last.type !== "signed") throw new Error("nothing was signed");
  return last.computeUnitLimit;
}

describe("the transaction `solve` signs carries the limit of the bounty's scheme", () => {
  for (const kind of ASSET_KINDS) {
    for (const side of [2, 3] as const) {
      it(`${kind} ${side * side}x${side * side}: the same bounty, read as scheme 2 and then as scheme 4, is signed with a limit above by the extra`, async () => {
        const two = stubProver(2, () => new Uint8Array(192));
        const four = stubProver(4, () => new Uint8Array(624));
        const s = await proofSetup({
          kind,
          side,
          scheme: 2,
          prover: two.prover,
          solvers: 1,
          winners: 1,
        });
        const created = await createProofBounty(s, { winners: 1, untracked: true });

        // The program may refuse either proof; what is asked here is the limit that was signed.
        const first = await api(s, 0)
          .solve({ bounty: created.bounty, solution: s.solution }, { onProgress: s.spy.progress })
          .then(
            () => null,
            (e: unknown) => e,
          );
        void first;
        const groth16 = signedLimit(s.spy.reports);

        setScheme(s, created.bounty, 4);
        const client = s.world.client(s.people[0] as never, {
          transport: s.spy.transport,
          config: { provers: [four.prover] },
        });
        const reports: ProgressReport[] = [];
        await client.sudokuBounty
          .solve(
            { bounty: created.bounty, solution: s.solution },
            { onProgress: (r) => reports.push(r) },
          )
          .then(
            () => null,
            (e: unknown) => e,
          );
        const plonk = signedLimit(reports);

        expect(four.calls.inputs, "the prover of scheme 4 was the one asked").toHaveLength(1);
        expect(plonk).toBeGreaterThan(groth16);
        expect(plonk).toBeLessThan(MAX_TRANSACTION_UNITS);
        expect(plonk).toBeGreaterThan(PLONK_VERIFIER_ALONE_UNITS[side]);
        expect(
          Math.abs(plonk - groth16 - Math.ceil(PLONK_EXTRA_UNITS[side] * 1.1)),
        ).toBeLessThanOrEqual(1);
      }, 120_000);
    }
  }
});
