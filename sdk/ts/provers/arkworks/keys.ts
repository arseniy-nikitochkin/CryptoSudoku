/** The proving keys of scheme 1 (spec 15.12). */

import type { BoxSide } from "../../src/board.ts";
import type { PinnedFile } from "../shared/files.ts";

export const PROVING_KEYS: Readonly<Record<BoxSide, PinnedFile>> = {
  2: {
    url: () => new URL("../../../../circuits/arkworks/keys/4x4.pk", import.meta.url),
    sha256: "030a6f637aa039d9992a571b0c133e21d2e4b239588eeb29b4b23a848a24c605",
  },
  3: {
    url: () => new URL("../../../../circuits/arkworks/keys/9x9.pk", import.meta.url),
    sha256: "60319e31e24ea65fb88434d241e3480370577204b4236c9bd8ee01b34a6a46e7",
  },
  4: {
    url: () => new URL("../../../../circuits/arkworks/keys/16x16.pk", import.meta.url),
    sha256: "8a46fd750fc5442f1a65aae20821ba94104a62c73dacc70a2bc9c9d85eaf47fc",
  },
};
