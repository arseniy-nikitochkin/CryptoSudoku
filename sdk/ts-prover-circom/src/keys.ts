/** The files of scheme 3 (spec 15.15): what the witness program and the proving key must hash to. */

import type { BoxSide, PinnedFile } from "@sudoku-bounty/sdk/provers/shared";

export interface CircomFiles {
  /** Circom's witness program, compiled to WebAssembly. */
  readonly witness: PinnedFile;
  readonly key: PinnedFile;
}

export const FILES: Readonly<Record<BoxSide, CircomFiles>> = {
  2: {
    witness: {
      url: () => new URL("../../../circuits/circom/keys/4x4.wasm", import.meta.url),
      sha256: "bffc673b5850cdc06f9a1484fc96ade9447fad3962afd736e7dd5b74132576e3",
    },
    key: {
      url: () => new URL("../../../circuits/circom/keys/4x4.zkey", import.meta.url),
      sha256: "f037ffcbf17c847cb29d4faf4fe1943f1d155dde05d138ec78466112dd8635ce",
    },
  },
  3: {
    witness: {
      url: () => new URL("../../../circuits/circom/keys/9x9.wasm", import.meta.url),
      sha256: "5987c14c4c8fb328b1a9e5e705e75433021da7144fffd50a9e0e09c24ecc128e",
    },
    key: {
      url: () => new URL("../../../circuits/circom/keys/9x9.zkey", import.meta.url),
      sha256: "6eca767b1a0c87a7bc46ae160e5741e7d21d3d5c110372c154e7ba54be3c07ec",
    },
  },
  4: {
    witness: {
      url: () => new URL("../../../circuits/circom/keys/16x16.wasm", import.meta.url),
      sha256: "c7820fb8d8ff8ba297ed83f43d52c6f6a5fbd7fd261addd20afef6ca8cccfc46",
    },
    key: {
      url: () => new URL("../../../circuits/circom/keys/16x16.zkey", import.meta.url),
      sha256: "19575ebc8cbfd6ba49ee6191e5c993124ea19ba28328c7d6ecdcbb0abcb70438",
    },
  },
};
