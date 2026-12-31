/**
 * Makes the devnet test keys of the third scheme (spec 15.6, 15.15): for each
 * board size a constraint system, a witness program and a proving key, and a
 * verifying key for the program.
 *
 * The setup is run by one party and is insecure by design: whoever runs it could
 * keep its secrets and forge proofs. The entropy is drawn here and is gone when
 * the process ends. Keys that bounties already use must not be replaced: a new
 * key needs a new scheme id (15.2), so nothing is written when one of the files
 * exists.
 *
 * It needs Circom 2.2.3 on the PATH, or its path in CIRCOM.
 */

import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { curves, powersOfTau, zKey } from "snarkjs";
import { concat } from "../src/points.ts";
import { verifyingKeyBytes } from "./verifying-key.ts";

const CIRCOM_VERSION = "2.2.3";
/** Starts the file of every verifying key made by a one-party setup. */
const INSECURE_SETUP_MARKER = "sudoku-bounty/insecure-test-setup/v1";
/** The board sizes, with the power of two that holds the rows of the circuit. */
const BOARDS = [
  { boxSide: 2, name: "4x4", power: 7 },
  { boxSide: 3, name: "9x9", power: 11 },
  { boxSide: 4, name: "16x16", power: 14 },
];

const root = fileURLToPath(new URL("../../..", import.meta.url));
const circuits = join(root, "circuits/circom");
const proving = join(circuits, "keys");
const verifying = join(root, "program/src/admission/proof/keys/circom");

const outputs = (name: string) => ({
  system: join(proving, `${name}.r1cs`),
  witness: join(proving, `${name}.wasm`),
  key: join(proving, `${name}.zkey`),
  verifyingKey: join(verifying, `${name}.vk`),
});

for (const path of BOARDS.flatMap(({ name }) => Object.values(outputs(name)))) {
  if (existsSync(path)) throw new Error(`${path} exists`);
}
const circom = process.env.CIRCOM ?? "circom";
const version = execFileSync(circom, ["--version"], { encoding: "utf8" }).trim();
if (version !== `circom compiler ${CIRCOM_VERSION}`) {
  throw new Error(`Circom ${CIRCOM_VERSION} is needed, this is: ${version}`);
}

const work = mkdtempSync(join(tmpdir(), "sudoku-bounty-setup-"));
const curve = await curves.getCurveFromName("bls12381");
try {
  const made: [path: string, contents: Uint8Array][] = [];
  for (const { boxSide, name, power } of BOARDS) {
    const file = (suffix: string) => join(work, `${name}${suffix}`);
    execFileSync(
      circom,
      [`${name}.circom`, "--prime", "bls12381", "--O1", "--r1cs", "--wasm", "-o", work],
      { cwd: circuits, stdio: ["ignore", "ignore", "inherit"] },
    );
    await powersOfTau.newAccumulator(curve, power, file("-0.ptau"));
    await powersOfTau.contribute(file("-0.ptau"), file("-1.ptau"), "devnet test", entropy());
    await powersOfTau.preparePhase2(file("-1.ptau"), file(".ptau"));
    await zKey.newZKey(file(".r1cs"), file(".ptau"), file("-0.zkey"));
    await zKey.contribute(file("-0.zkey"), file(".zkey"), "devnet test", entropy());

    const key = await zKey.exportVerificationKey(file(".zkey"));
    const out = outputs(name);
    made.push(
      [out.system, readFileSync(file(".r1cs"))],
      [out.witness, readFileSync(join(work, `${name}_js`, `${name}.wasm`))],
      [out.key, readFileSync(file(".zkey"))],
      [
        out.verifyingKey,
        concat([
          new TextEncoder().encode(INSECURE_SETUP_MARKER),
          verifyingKeyBytes(boxSide, key, curve),
        ]),
      ],
    );
    console.log(`${name}: made`);
  }
  mkdirSync(proving, { recursive: true });
  mkdirSync(verifying, { recursive: true });
  const started: string[] = [];
  try {
    for (const [path, contents] of made) {
      // `wx` fails on a file that appeared since the check above, which is then not removed here.
      const file = openSync(path, "wx");
      started.push(path);
      try {
        writeFileSync(file, contents);
      } finally {
        closeSync(file);
      }
      console.log(`${path.slice(root.length)}: ${contents.length} bytes`);
    }
  } catch (error) {
    // A part of a setup is of no use, and would keep the next run from starting.
    for (const path of started) rmSync(path, { force: true });
    throw error;
  }
} finally {
  await curve.terminate();
  rmSync(work, { recursive: true, force: true });
}

function entropy(): string {
  return randomBytes(64).toString("hex");
}
