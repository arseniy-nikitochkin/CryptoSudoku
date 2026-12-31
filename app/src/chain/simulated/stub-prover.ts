/**
 * The simulation's stub provers (spec 8 "Proof mode"): no circuit, no proof
 * system. A stub checks the solution as a real prover's witness generation
 * would (an invalid solution has no proof), waits through placeholder
 * durations, and returns random bytes.
 *
 * The bytes carry a tag of the statement, so that the simulated verifier can
 * tell a proof made for this wallet from one copied from another (the binding
 * of 15.3): the first 16 bytes are a non-cryptographic hash of the scheme, the
 * board and the wallet. It stands in for the binding only; it proves nothing.
 */

import { type Address, getAddressEncoder } from "@solana/kit";
import type { BoxSide } from "../../sudoku/board.ts";
import { checkSolution } from "../../sudoku/rules.ts";
import { type ProveInput, type ProverStage, type SolutionProver, schemeById } from "../schemes.ts";

/** Bytes of the tag at the start of a stub proof. */
export const STUB_TAG_BYTES = 16;

const DOMAIN = new TextEncoder().encode("sudoku-bounty/stub-proof/v2");

/** A 128-bit non-cryptographic hash (cyrb128 over bytes). For the stub's tag only. */
function hash128(bytes: Uint8Array): Uint8Array {
  let h1 = 1779033703;
  let h2 = 3144134277;
  let h3 = 1013904242;
  let h4 = 2773480762;
  for (const k of bytes) {
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  h1 ^= h2 ^ h3 ^ h4;
  h2 ^= h1;
  h3 ^= h1;
  h4 ^= h1;
  const out = new Uint8Array(16);
  const view = new DataView(out.buffer);
  view.setUint32(0, h1 >>> 0, true);
  view.setUint32(4, h2 >>> 0, true);
  view.setUint32(8, h3 >>> 0, true);
  view.setUint32(12, h4 >>> 0, true);
  return out;
}

/** The tag a stub proof for (scheme, board, wallet) starts with. */
export function stubProofTag(
  scheme: number,
  boxSide: number,
  givens: Uint8Array,
  wallet: string,
): Uint8Array {
  const walletBytes = getAddressEncoder().encode(wallet as Address);
  // The scheme id is a u16 (15.2), little-endian.
  const input = new Uint8Array(DOMAIN.length + 3 + givens.length + 32);
  input.set(DOMAIN, 0);
  input[DOMAIN.length] = scheme & 0xff;
  input[DOMAIN.length + 1] = (scheme >> 8) & 0xff;
  input[DOMAIN.length + 2] = boxSide & 0xff;
  input.set(givens, DOMAIN.length + 3);
  input.set(walletBytes, DOMAIN.length + 3 + givens.length);
  return hash128(input);
}

/** Whether a stub proof carries the tag for (scheme, board, wallet). The simulated verifier's whole test. */
export function stubProofMatches(
  proof: Uint8Array,
  scheme: number,
  boxSide: number,
  givens: Uint8Array,
  wallet: string,
): boolean {
  if (proof.length < STUB_TAG_BYTES) return false;
  const tag = stubProofTag(scheme, boxSide, givens, wallet);
  for (let i = 0; i < STUB_TAG_BYTES; i++) if (proof[i] !== tag[i]) return false;
  return true;
}

/** Random bytes; WebCrypto when present, else `Math.random` (simulation only). */
export function randomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length);
  const crypto = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } })
    .crypto;
  if (crypto?.getRandomValues) {
    for (let offset = 0; offset < length; offset += 65_536)
      crypto.getRandomValues(out.subarray(offset, Math.min(length, offset + 65_536)));
  } else {
    for (let i = 0; i < length; i++) out[i] = Math.floor(Math.random() * 256);
  }
  return out;
}

/** The witness is not satisfiable: the solution is not valid for the board. */
export class StubWitnessError extends Error {
  constructor() {
    super("the solution is not valid for this board, so no proof exists");
    this.name = "StubWitnessError";
  }
}

/** Cancelled through the prover's `AbortSignal`. */
export class StubProverCancelled extends Error {
  constructor() {
    super("proving cancelled");
    this.name = "StubProverCancelled";
  }
}

function wait(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new StubProverCancelled());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new StubProverCancelled());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Runs one placeholder stage, reporting progress about ten times. */
async function stage(
  name: ProverStage,
  ms: number,
  onProgress: ((stage: ProverStage, fraction: number) => void) | undefined,
  signal: AbortSignal | undefined,
): Promise<void> {
  const ticks = Math.max(1, Math.min(10, Math.round(ms / 80)));
  onProgress?.(name, 0);
  for (let i = 1; i <= ticks; i++) {
    await wait(ms / ticks, signal);
    onProgress?.(name, i / ticks);
  }
}

/** The stub prover of one scheme (spec 8). */
export function createStubProver(
  scheme: number,
  options: { readonly timeScale?: number } = {},
): SolutionProver {
  const info = schemeById(scheme);
  if (!info) throw new RangeError(`unknown scheme ${scheme}`);
  const scale = options.timeScale ?? 1;
  return {
    scheme,
    delivery: info.delivery,
    stub: true,
    supports(boxSide: BoxSide) {
      return info.boxSides.includes(boxSide);
    },
    async prove(input: ProveInput, onProgress, signal) {
      const boxSide = Math.round(Math.sqrt(Math.sqrt(input.givens.length)));
      await stage("load-prover", info.stub.loadProverMs * scale, onProgress, signal);
      await stage("compute-witness", info.stub.witnessMs * scale, onProgress, signal);
      if (!checkSolution(boxSide, input.givens, input.solution).ok) throw new StubWitnessError();
      await stage("prove", info.stub.proveMs * scale, onProgress, signal);
      await stage("serialise", info.stub.serialiseMs * scale, onProgress, signal);
      const proof = randomBytes(info.stub.proofBytes);
      proof.set(stubProofTag(scheme, boxSide, input.givens, input.wallet), 0);
      return proof;
    },
  };
}
