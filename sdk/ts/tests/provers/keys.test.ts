// The SHA-256 constants the provers carry match the key files they pin (spec 7.5 "Provers", 15.12,
// 15.14), the sizes of spec 15.12, and what the build leaves in `provers/*/generated/`.

import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PROVING_KEYS } from "../../provers/arkworks/keys.ts";
import { FILES } from "../../provers/gnark/keys.ts";
import { FILES as PLONK_FILES } from "../../provers/gnark-plonk/keys.ts";

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const read = (url: URL) => new Uint8Array(readFileSync(fileURLToPath(url)));
const SIDES = [2, 3, 4] as const;

describe("the arkworks proving keys", () => {
  // Spec 15.12: the size of each key in arkworks' uncompressed form.
  const sizes = { 2: 73_584, 3: 939_984, 4: 5_942_640 } as const;
  for (const side of SIDES) {
    const name = `${side * side}x${side * side}`;
    it(`${name}: the file exists where the loader looks, has the size of the spec and the SHA-256 the prover carries`, () => {
      const pinned = PROVING_KEYS[side];
      const url = pinned.url();
      expect(url.protocol).toBe("file:");
      expect(basename(url.pathname)).toBe(`${name}.pk`);
      expect(url.pathname).toContain("/circuits/arkworks/keys/");
      const bytes = read(url);
      expect(bytes.length).toBe(sizes[side]);
      expect(sha256(bytes)).toBe(pinned.sha256);
      expect(pinned.sha256).toMatch(/^[0-9a-f]{64}$/);
    });
  }

  it("the three keys are three different files", () => {
    expect(new Set(SIDES.map((s) => PROVING_KEYS[s].sha256)).size).toBe(3);
  });
});

describe("the gnark proving keys and constraint systems", () => {
  for (const side of SIDES) {
    const name = `${side * side}x${side * side}`;
    for (const [part, extension] of [
      ["key", "pk"],
      ["system", "r1cs"],
    ] as const) {
      it(`${name} ${part}: the file exists where the loader looks and has the SHA-256 the prover carries`, () => {
        const pinned = FILES[side][part];
        const url = pinned.url();
        expect(url.protocol).toBe("file:");
        expect(basename(url.pathname)).toBe(`${name}.${extension}`);
        expect(url.pathname).toContain("/circuits/gnark/keys/");
        const bytes = read(url);
        expect(bytes.length).toBeGreaterThan(0);
        expect(sha256(bytes)).toBe(pinned.sha256);
        expect(pinned.sha256).toMatch(/^[0-9a-f]{64}$/);
      });
    }
  }

  it("the six files hash to six different values, and no key shares a hash with an arkworks key", () => {
    const all = SIDES.flatMap((s) => [FILES[s].key.sha256, FILES[s].system.sha256]);
    expect(new Set(all).size).toBe(6);
    for (const side of SIDES) expect(all).not.toContain(PROVING_KEYS[side].sha256);
  });

  it("the sizes are those of spec 15.14 to its precision: about 93 KB, 901 KB and 5.5 MB of key and system together", () => {
    const total = (side: 2 | 3 | 4) =>
      read(FILES[side].key.url()).length + read(FILES[side].system.url()).length;
    expect(total(2) / 1_000).toBeGreaterThan(85);
    expect(total(2) / 1_000).toBeLessThan(100);
    expect(total(3) / 1_000).toBeGreaterThan(880);
    expect(total(3) / 1_000).toBeLessThan(920);
    expect(total(4) / 1_000_000).toBeGreaterThan(5.3);
    expect(total(4) / 1_000_000).toBeLessThan(5.7);
  });
});

describe("the PLONK proving keys and constraint systems (spec 15.16)", () => {
  // Spec 15.16 "Prover": 148 KB and 836 KB of key, 5 KB and 38 KB of constraint system.
  const sizes = {
    2: { key: [147_000, 149_000], system: [4_500, 5_500] },
    3: { key: [835_000, 837_000], system: [37_500, 38_500] },
  } as const;
  for (const side of [2, 3] as const) {
    const name = `${side * side}x${side * side}`;
    for (const [part, extension] of [
      ["key", "pk"],
      ["system", "scs"],
    ] as const) {
      it(`${name} ${part}: the file exists where the loader looks, has the size of the spec and the SHA-256 the prover carries`, () => {
        const pinned = PLONK_FILES[side][part];
        const url = pinned.url();
        expect(url.protocol).toBe("file:");
        expect(basename(url.pathname)).toBe(`${name}.${extension}`);
        expect(url.pathname).toContain("/circuits/gnark/keys/plonk/");
        const bytes = read(url);
        const [low, high] = sizes[side][part];
        expect(bytes.length).toBeGreaterThan(low);
        expect(bytes.length).toBeLessThan(high);
        expect(sha256(bytes)).toBe(pinned.sha256);
        expect(pinned.sha256).toMatch(/^[0-9a-f]{64}$/);
      });
    }
  }

  it("the scheme has files for 4x4 and 9x9 only, and its four files hash to four values that no Groth16 file shares", () => {
    expect(Object.keys(PLONK_FILES).sort()).toEqual(["2", "3"]);
    const plonk = ([2, 3] as const).flatMap((s) => [
      PLONK_FILES[s].key.sha256,
      PLONK_FILES[s].system.sha256,
    ]);
    expect(new Set(plonk).size).toBe(4);
    const others = SIDES.flatMap((s) => [
      FILES[s].key.sha256,
      FILES[s].system.sha256,
      PROVING_KEYS[s].sha256,
    ]);
    for (const hash of plonk) expect(others).not.toContain(hash);
  });
});

describe("the generated files", () => {
  const providers = join(fileURLToPath(new URL("../../provers", import.meta.url)));
  const folders = readdirSync(providers).filter((name) => {
    try {
      return statSync(join(providers, name, "generated")).isDirectory();
    } catch {
      return false;
    }
  });

  it("there is a generated folder for each prover", () => {
    expect(folders.sort()).toEqual(["arkworks", "gnark", "gnark-plonk", "plonky3"]);
  });

  it("plonky3 (scheme 5) has no key: no keys module, and nothing in its folder is a proving key or a key file", () => {
    const names = readdirSync(join(providers, "plonky3"), { recursive: true }).map(String);
    expect(names.filter((name) => /keys?(\.|$|\/)/i.test(name))).toEqual([]);
    expect(names.filter((name) => /\.(pk|vk|key|zkey|bin)$/i.test(name))).toEqual([]);
  });

  /** Paths of a home directory, as a build on a developer's machine leaves them. */
  const HOME_PATH = /\/Users\/[^\s/"'\\\0]+|\/home\/[^\s/"'\\\0]+|C:\\Users\\[^\s\\"']+/g;

  for (const folder of ["arkworks", "gnark", "gnark-plonk", "plonky3"]) {
    it(`${folder}: no file under generated/ contains a home-directory path`, () => {
      const directory = join(providers, folder, "generated");
      const files = readdirSync(directory, { recursive: true, withFileTypes: true }).filter((e) =>
        e.isFile(),
      );
      expect(files.length).toBeGreaterThan(0);
      const found: string[] = [];
      for (const file of files) {
        const path = join(file.parentPath, file.name);
        // latin1 keeps every byte as one character, so binary files are searched byte for byte.
        const text = readFileSync(path).toString("latin1");
        for (const match of text.matchAll(HOME_PATH)) {
          found.push(`${path.slice(providers.length)}: ${match[0]}`);
        }
      }
      expect(found).toEqual([]);
    });
  }
});
