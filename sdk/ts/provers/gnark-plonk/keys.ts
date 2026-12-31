/** The proving keys and constraint systems of scheme 4 (spec 15.16). */

import type { GoFiles } from "../shared/go.ts";

export const FILES = {
  2: {
    key: {
      url: () => new URL("../../../../circuits/gnark/keys/plonk/4x4.pk", import.meta.url),
      sha256: "2facf2e8d3561320eeae8220f49dac7f73487959d347905f04a333893332077d",
    },
    system: {
      url: () => new URL("../../../../circuits/gnark/keys/plonk/4x4.scs", import.meta.url),
      sha256: "8a59ca440457bc714615c20bc38693c3ad220a760a10d9c89daae18b53b828d5",
    },
  },
  3: {
    key: {
      url: () => new URL("../../../../circuits/gnark/keys/plonk/9x9.pk", import.meta.url),
      sha256: "35a224c43cf75c186b548cc80d7eb7ee71aa8e13ccf5dab8b7023d7478e1c4fc",
    },
    system: {
      url: () => new URL("../../../../circuits/gnark/keys/plonk/9x9.scs", import.meta.url),
      sha256: "fc03f8bb0e24f1f35e6e4f6f78ab38cf5a4b5c22eeb760a8b1282978b450f834",
    },
  },
} satisfies Readonly<Record<2 | 3, GoFiles>>;
