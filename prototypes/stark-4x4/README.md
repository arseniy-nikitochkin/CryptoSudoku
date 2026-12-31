# Prototype of milestone M17

A 4x4 sudoku STARK with Plonky3 0.8.0 in its hiding mode, proved natively and checked by Plonky3's own verifier inside a Solana runtime. It measures what the design of step 3 (section 15.4 of [docs/spec.md](../../docs/spec.md)) depends on: proof size and compute. It is not part of the product and has had no independent review.

| Path | Content |
| --- | --- |
| `src/lib.rs` | The statement as constraints, and its public inputs |
| `src/config.rs` | The proof system's configuration |
| `src/bin/measure.rs` | Proof size, security and proving time for a range of parameters |
| `onchain/` | Plonky3's verifier as a Solana program, and its cost under Mollusk |

It is a Cargo workspace of its own, so its dependencies cannot move the versions pinned for the program.

## Run

```bash
cargo test --release -p stark-4x4
cargo run --release --bin measure
cargo build-sbf --manifest-path onchain/Cargo.toml --tools-version v1.57 --sbf-out-dir target/deploy
RUST_LOG=solana_runtime::message_processor=debug cargo test --release -p stark-4x4-onchain -- --nocapture --test-threads 1
```

The build reports three functions of Plonky3's Poseidon code whose stack frames are too large. This configuration hashes with SHA-256 and does not call them.

## Configuration

| Choice | Value | Reason |
| --- | --- | --- |
| Field | KoalaBear (31 bits), challenges in its extension of degree 4 | A product fits a 64-bit register |
| Hash | SHA-256 for the Merkle trees and the transcript | A syscall on Solana |
| Trace | 16 columns, one per cell; every row holds the whole solution | No constraint links two rows, so the trace is opened at one point only |
| Rows | 64 | Hiding needs at least `2 * (queries + 4 * opening points)` rows. Plonky3 doubles them with random rows |
| Hiding | Hiding FRI with 4 random codewords, 8 salt elements per leaf | Plonky3 refuses fewer codewords than the extension's degree |
| Constraints | 16 givens and 16 ranges, then a sum of 10 and a product of 24 for each of 12 groups | Four numbers from 1 to 4 with that sum and product are all different. The highest degree is 4 |
| Public inputs | 27: the wallet in 11 chunks of 3 bytes, then 16 givens | 3 bytes are below the field's prime. The transcript absorbs all of them |

## Measurements

Taken on 2027-01-01 on an Intel Core i9-9880H. All rows have 16 bits of grinding and fold 8 to 1. Security is what Plonky3's own calculator reports for the parameters: a proven bound, and a conjectured one.

| Rows | Blowup | Queries | Proven bits | Conjectured bits | Proof, bytes | Plonky3's verifier, compute units |
| --- | --- | --- | --- | --- | --- | --- |
| 32 | 64 | 11 | 48 | 81 | 23,254 | 3,141,565 |
| 64 | 64 | 15 | 60 | 103 | 34,203 | 3,988,942 |
| 64 | 64 | 22 | 81 | 103 | 46,035 | 5,016,097 |
| 64 | 32 | 26 | 80 | 104 | 48,223 | 5,459,875 |

- A proof with 100 proven bits takes 170 to 240 KB with these building blocks.
- Folding 2 to 1 makes the proof of the third row about 61 KB.
- Proof size varies by a few percent between proofs, because paths that share nodes are merged.
- Native proving took between 0.1 and 0.3 seconds. The browser is not measured.
- The compute figures are above the limit of one transaction, 1.4 million. They were taken with the limit raised and a heap of 256 KiB whose freed blocks are used again.
- Reading the proof costs 280,000 to 620,000 of those units.

One operation, 100 runs each, loop included:

| Operation | Compute units |
| --- | --- |
| Extension times extension | 163 |
| Extension times base | 70 |
| Extension plus extension | 45 |
| Extension inverse | 1,312 |
| SHA-256 of 64 bytes | 164 |
| SHA-256 of 128 bytes | 196 |

A query reads 92 base-field values from three trees, 64 of them from the quotient. The proof of the third row carries 655 sibling digests and has 3 folding rounds.

## What follows from it

- The upload dominates: at about 1,000 bytes per transaction, the third row takes 47 transactions.
- **Estimate, not measured:** a verifier written for this one statement needs 0.6 to 0.9 million units for the third row, so it would fit one transaction. It adds up about 800 hashes, 2,000 column terms and 66 folds from the table above, and leaves out Plonky3's parsing, allocation and symbolic evaluation.
- Constraints of a lower degree would shrink the quotient's share of each query.
