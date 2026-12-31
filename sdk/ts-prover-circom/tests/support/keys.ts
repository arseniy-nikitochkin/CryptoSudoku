/** Paths and the verifying keys that snarkjs exports from the committed proving keys. */

import { fileURLToPath } from "node:url";
import { type Curve, curves, type Groth16VerifyingKey, zKey } from "snarkjs";
import type { Box } from "./board.ts";
import { NAMES } from "./board.ts";

export const root = new URL("../../../../", import.meta.url);

export const keyPath = (box: Box, extension: "r1cs" | "wasm" | "zkey") =>
  fileURLToPath(new URL(`circuits/circom/keys/${NAMES[box]}.${extension}`, root));

export const programKeyPath = (box: Box) =>
  fileURLToPath(new URL(`program/src/admission/proof/keys/circom/${NAMES[box]}.vk`, root));

export const MARKER = "sudoku-bounty/insecure-test-setup/v1";

let curve: Promise<Curve> | undefined;
export function bls(): Promise<Curve> {
  curve ??= curves.getCurveFromName("bls12381");
  return curve;
}

export async function closeCurve(): Promise<void> {
  if (curve !== undefined) await (await curve).terminate();
  curve = undefined;
}

const exported = new Map<Box, Promise<Groth16VerifyingKey>>();
/** The verifying key of snarkjs for a board size, from the committed proving key. */
export function exportedKey(box: Box): Promise<Groth16VerifyingKey> {
  let found = exported.get(box);
  if (found === undefined) {
    found = zKey.exportVerificationKey(keyPath(box, "zkey"));
    exported.set(box, found);
  }
  return found;
}
