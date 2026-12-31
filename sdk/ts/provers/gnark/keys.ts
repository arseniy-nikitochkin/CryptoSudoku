/** The proving keys and constraint systems of scheme 2 (spec 15.14). */

import type { BoxSide } from "../../src/board.ts";
import type { PinnedFile } from "../shared/files.ts";

export interface GnarkFiles {
  readonly key: PinnedFile;
  readonly system: PinnedFile;
}

export const FILES: Readonly<Record<BoxSide, GnarkFiles>> = {
  2: {
    key: {
      url: () => new URL("../../../../circuits/gnark/keys/4x4.pk", import.meta.url),
      sha256: "650602b893348901368b369fbea406b54e99c84696df67031e3a142283182da1",
    },
    system: {
      url: () => new URL("../../../../circuits/gnark/keys/4x4.r1cs", import.meta.url),
      sha256: "b1ac6148fd3a29e8491e36a40ce06001a59bcbc5825ba0fa8bbfb722f2676b19",
    },
  },
  3: {
    key: {
      url: () => new URL("../../../../circuits/gnark/keys/9x9.pk", import.meta.url),
      sha256: "ac2384dae94ffecfb635fbd58b3a9d959fb97288010587aa04b1a56f1830c5b3",
    },
    system: {
      url: () => new URL("../../../../circuits/gnark/keys/9x9.r1cs", import.meta.url),
      sha256: "4e775f902dd4b6892e51940279560093215d6ada6a501844879b9319be5e24c6",
    },
  },
  4: {
    key: {
      url: () => new URL("../../../../circuits/gnark/keys/16x16.pk", import.meta.url),
      sha256: "a3f0f96c3c742bffe517d58456762655936d102037077c174a4d9b8c4ba357ae",
    },
    system: {
      url: () => new URL("../../../../circuits/gnark/keys/16x16.r1cs", import.meta.url),
      sha256: "3c36b9de0633a272989c1106895af5853abe950d4ec1a8172d297b12d0a8b6a2",
    },
  },
};
