# Circom prover

`@sudoku-bounty/prover-circom` makes the proofs of scheme 3, Groth16 over BLS12-381 with Circom and snarkjs (spec 15.15), for the TypeScript SDK. It runs in browsers and in Node 24 or newer.

```ts
import { circomGroth16 } from "@sudoku-bounty/prover-circom";
import { sudokuBounty } from "@sudoku-bounty/sdk";

const plugin = sudokuBounty({ provers: [circomGroth16()] });
```

- In a browser it proves in a Web Worker. The worker's content security policy needs `script-src 'self' 'wasm-unsafe-eval'` and `connect-src 'self'`. `circomGroth16({ worker: false })` proves in the calling thread.
- The files of a board size are loaded with the first proof and refused when their SHA-256 is not the one in `src/keys.ts`.
- The keys come from a setup run by one party, who could forge proofs. They are for devnet only.

## Licence

This package is under GPL-3.0 (`LICENSE`), because it contains snarkjs. A program that ships it is under GPL-3.0 as a whole. That is why it is not part of `@sudoku-bounty/sdk`.

## The keys

`pnpm --filter @sudoku-bounty/prover-circom run setup:devnet` made the files in `circuits/circom/keys/` and the program's verifying keys. It needs Circom 2.2.3, on the `PATH` or named in `CIRCOM`, takes several minutes, and refuses to run while one of the files exists: bounties already made depend on them (spec 15.2).
