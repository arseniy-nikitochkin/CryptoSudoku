/**
 * Prints proofs of the third scheme (spec 15.15) for the program's tests: for each
 * board size a proof of the fixtures' statement for a fixed wallet, a proof for the
 * same wallet and a puzzle that differs in one cell, and, on the 4x4 board, a proof
 * for a second wallet. The statements are those of program/tests/common/mod.rs: the
 * solution is the shifted-rows grid and every third cell of it, from the first, is
 * left empty in the givens. The proofs are made by the package's prover with the
 * committed proving keys, with fresh randomness, so the output differs on every
 * run; the committed file is one run:
 *
 *   node setup/proof-vectors.ts > ../../circuits/vectors/proofs-scheme-3.json
 */

import { prove } from "../src/engine.ts";

// The public keys of the ed25519 keys with the seeds 0x51 and 0x52 repeated 32
// times, which the program's tests use as the solvers' keypairs.
const WALLET_A = "c050c5637a44fa8629fff3cccce2300cb362a63d99d95fc54145266f4332445a";
const WALLET_B = "2012cb90ca60e8e5d8daf66e2272d2233e0486d557e8c66141ed8920177d7eb7";

const note =
  "Proofs of the third scheme (Groth16 over BLS12-381, Circom) made by sdk/ts-prover-circom/setup/proof-vectors.ts with the committed proving keys and fresh randomness, once. kind: valid is the fixtures' statement for the wallet; other_givens is the same wallet and solution with the given at cell 1 emptied; valid_b is the fixtures' statement for the second wallet. givens and solution have one integer per cell, row by row; wallet is 64 hex digits and proof 384 (192 bytes). The wallets are the public keys of the ed25519 seeds 0x51 and 0x52 repeated 32 times.";

const vectors = [];
for (const boxSide of [2, 3, 4] as const) {
  const n = boxSide * boxSide;
  const solution: number[] = [];
  const givens: number[] = [];
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const cell = ((boxSide * (r % boxSide) + Math.floor(r / boxSide) + c) % n) + 1;
      solution.push(cell);
      givens.push((r * n + c) % 3 === 0 ? 0 : cell);
    }
  }
  const other = [...givens];
  other[1] = 0;
  const cases = [
    { kind: "valid", wallet: WALLET_A, givens },
    { kind: "other_givens", wallet: WALLET_A, givens: other },
    ...(boxSide === 2 ? [{ kind: "valid_b", wallet: WALLET_B, givens }] : []),
  ];
  for (const { kind, wallet, givens: g } of cases) {
    const proof = await prove({
      boxSide,
      givens: Uint8Array.from(g),
      solution: Uint8Array.from(solution),
      wallet: Uint8Array.from(Buffer.from(wallet, "hex")),
    });
    vectors.push({
      kind,
      box_side: boxSide,
      wallet,
      givens: g,
      solution,
      proof: Buffer.from(proof).toString("hex"),
    });
  }
}
console.log(JSON.stringify({ note, scheme: 3, vectors }, null, 1));
