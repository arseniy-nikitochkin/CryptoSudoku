/**
 * Proves in the thread it runs in: the worker's in a browser, the caller's in
 * Node. The files of a board size are loaded on first use and kept.
 */

/// <reference path="./snarkjs.d.ts" />

import { type BoxSide, fetchPinned, once, type Prove } from "@sudoku-bounty/sdk/provers/shared";
import { groth16 } from "snarkjs";
import { FILES } from "./keys.ts";
import { concat, g1Compressed, g2Compressed } from "./points.ts";

const CHUNK_LENGTH = 31;

const loadFiles = once((boxSide: BoxSide) =>
  Promise.all([fetchPinned(FILES[boxSide].witness), fetchPinned(FILES[boxSide].key)]),
);

/**
 * The generated witness program checks every rule of the circuit, so a wrong
 * solution fails there. snarkjs draws the proof's randomness from a ChaCha20
 * stream, seeded once per thread from the system. In a browser without
 * `getRandomValues` it would seed from `Math.random`, and proofs whose randomness
 * can be guessed can be forged from, so nothing is proved there.
 */
export const prove: Prove = async ({ boxSide, givens, solution, wallet }) => {
  if (typeof globalThis.crypto?.getRandomValues !== "function") {
    throw new Error("There is no secure source of randomness here, so nothing is proved.");
  }
  const [witness, key] = await loadFiles(boxSide);
  const input = {
    wallet: pack(wallet),
    givens: pack(givens),
    cells: [...solution],
    clues: [...givens],
  };
  // One thread: this code already runs in a worker of its own, and more would
  // need permissions that a content security policy should not have to give.
  const options = { singleThread: true };
  const { proof } = await groth16
    .fullProve(input, witness, key, undefined, undefined, options)
    .catch((cause) => {
      throw new Error("The solution does not solve this puzzle, or the proof failed.", { cause });
    });
  return concat([g1Compressed(proof.pi_a), g2Compressed(proof.pi_b), g1Compressed(proof.pi_c)]);
};

/** The public inputs of spec 15.3: chunks of 31 bytes, read as little-endian numbers. */
function pack(bytes: Uint8Array): bigint[] {
  const chunks: bigint[] = [];
  for (let start = 0; start < bytes.length; start += CHUNK_LENGTH) {
    const chunk = bytes.subarray(start, start + CHUNK_LENGTH);
    chunks.push(chunk.reduceRight((value, byte) => value * 256n + BigInt(byte), 0n));
  }
  return chunks;
}
