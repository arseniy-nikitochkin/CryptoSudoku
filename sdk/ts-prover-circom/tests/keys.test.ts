/**
 * The committed keys (spec 15.6, 15.15): each verifying key of the program is
 * the conversion of its proving key behind the marker, and `src/keys.ts` carries
 * the SHA-256 of the files the prover loads.
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { verifyingKeyBytes } from "../setup/verifying-key.ts";
import { FILES } from "../src/keys.ts";
import { BOX_SIDES, type Box, NAMES } from "./support/board.ts";
import { bls, closeCurve, exportedKey, keyPath, MARKER, programKeyPath } from "./support/keys.ts";

afterAll(closeCurve);

const sha256 = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

describe.each(BOX_SIDES)("the keys for box side %i", (box: Box) => {
  it("has a verifying key that is the marker and the conversion of the proving key", async () => {
    const file = readFileSync(programKeyPath(box));
    const converted = verifyingKeyBytes(box, await exportedKey(box), await bls());
    const expected = Buffer.concat([Buffer.from(MARKER), converted]);
    expect(file.length).toBe(expected.length);
    expect(file.equals(expected)).toBe(true);
  });

  it("is hashed in src/keys.ts: the witness program and the proving key", () => {
    const { witness, key } = FILES[box];
    expect(sha256(keyPath(box, "wasm"))).toBe(witness.sha256);
    expect(sha256(keyPath(box, "zkey"))).toBe(key.sha256);
    // The hash is of the file that the URL names.
    expect(fileURLToPath(witness.url())).toBe(keyPath(box, "wasm"));
    expect(fileURLToPath(key.url())).toBe(keyPath(box, "zkey"));
    expect(witness.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(key.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("has every file beside the others", () => {
    for (const extension of ["r1cs", "wasm", "zkey"] as const) {
      expect(existsSync(keyPath(box, extension)), `${NAMES[box]}.${extension}`).toBe(true);
    }
  });
});

describe("src/keys.ts", () => {
  it("has the three board sizes and no hash twice", () => {
    expect(Object.keys(FILES).sort()).toEqual(["2", "3", "4"]);
    const hashes = BOX_SIDES.flatMap((box) => [FILES[box].witness.sha256, FILES[box].key.sha256]);
    expect(new Set(hashes).size).toBe(6);
  });
});
