# Prototype of milestone M11

A 4x4 sudoku circuit in arkworks (Groth16 over BLS12-381), proved natively and in a browser, and checked by a prototype of the on-chain verifier. It is the record behind section 15 of [docs/spec.md](../../docs/spec.md) and is not part of the product: the program's own verifier and circuits are built to that section.

| Path | Content |
| --- | --- |
| `src/` | The circuit, setup, proving, and the byte form of keys and proofs |
| `onchain/` | The verifier as a Solana program, and its tests under Mollusk and LiteSVM |
| `web/` | The prover compiled to WebAssembly, a page that runs it, and the script that measures it |

It is a Cargo workspace of its own, so its dependencies cannot move the versions pinned for the program.

## Run

```bash
cargo test -p groth16-4x4
cargo build-sbf --manifest-path onchain/Cargo.toml --tools-version v1.57 --sbf-out-dir target/deploy
RUST_LOG=off cargo test --release -p groth16-4x4-onchain -- --nocapture

rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.130 --locked --root target/tools
CHROME=<path of a Chrome or chrome-headless-shell binary> node web/measure.mjs
```

## Measurements

Taken on 2026-12-30 on an Intel Core i9-9880H with Rust 1.100.1. Browser figures are from headless Chrome on the same machine, with one thread.

| What | Value |
| --- | --- |
| Constraints | 123: 16 givens, 48 cell range, 56 pairs, 1 packed givens, 2 wallet |
| Public inputs | 3: two for the wallet, one for the givens |
| Proof | 192 bytes |
| Verifying key, uncompressed | 1,056 bytes |
| Proving key | 73,584 bytes uncompressed (59,576 with brotli), 36,816 compressed |
| Verification, a valid proof | 91,131 compute units, the same under Mollusk 0.16.4 and LiteSVM 0.18.4 |
| of which syscalls, from their costs in solana-program-runtime 4.3.2 | 86,029 |
| Transaction with the proof and the givens, two accounts | 412 bytes |
| Proving, native, threads on, one run | 43 ms |
| Proving, browser, 20 runs | first 120 ms, median 91 ms, slowest 120 ms |
| WebAssembly module | 575,211 bytes, 131,891 with brotli |
| Module ready, key read, browser | 15 ms, 9 ms |

About 4,000 of the compute units compare the pairing's 576-byte result byte by byte. The estimate before the prototype was 80,000 to 120,000 for 1 to 8 public inputs.

## What was accepted and refused

In the built program: a valid proof was accepted, natively made and made in the browser. Refused were a proof with A, B or C replaced by another point, one sent by another wallet, one made for givens that differ in any one cell, and one whose A, B or C is off its curve (A and C), outside its subgroup, above the field's prime or the point at infinity.

Decompression, scalar multiplication and pairing check the curve and the subgroup themselves. Decompression accepts the point at infinity, so the verifier refuses it.
