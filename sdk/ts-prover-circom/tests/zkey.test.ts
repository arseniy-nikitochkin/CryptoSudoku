/**
 * Each committed proving key belongs to the constraint system beside it (spec 15.15
 * "Setup"): the header's variable and public-input counts match, and the key's
 * coefficient section is the A and B rows of the system, each value times R^2 mod r
 * (the system holds values already scaled by R, and snarkjs scales them again for
 * its Montgomery form), plus the rows snarkjs adds itself, one for
 * the constant and one for each public input. The key file is read here from the
 * iden3 binary format, not through snarkjs.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BOX_SIDES, type Box, NAMES } from "./support/board.ts";
import { keyPath } from "./support/keys.ts";
import { type R1cs, readR1cs } from "./support/r1cs.ts";

interface ZkeyFile {
  readonly protocol: number;
  readonly q: bigint;
  readonly r: bigint;
  readonly variables: number;
  readonly publicInputs: number;
  readonly domainSize: number;
  /** Section 4: every coefficient as "matrix,constraint,signal,value". */
  readonly coefficients: string[];
}

const readNumber = (bytes: Uint8Array, at: number, length: number): bigint => {
  let value = 0n;
  for (let i = length - 1; i >= 0; i--) value = (value << 8n) | BigInt(bytes[at + i] as number);
  return value;
};

function readZkey(bytes: Uint8Array): ZkeyFile {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (Buffer.from(bytes.subarray(0, 4)).toString("latin1") !== "zkey")
    throw new Error("not a zkey");
  const count = view.getUint32(8, true);
  const sections = new Map<number, Uint8Array>();
  let offset = 12;
  for (let i = 0; i < count; i++) {
    const type = view.getUint32(offset, true);
    const size = Number(view.getBigUint64(offset + 4, true));
    sections.set(type, bytes.subarray(offset + 12, offset + 12 + size));
    offset += 12 + size;
  }
  const first = sections.get(1) as Uint8Array;
  const header = sections.get(2) as Uint8Array;
  const body = sections.get(4) as Uint8Array;
  const n8q = Number(readNumber(header, 0, 4));
  const q = readNumber(header, 4, n8q);
  const n8r = Number(readNumber(header, 4 + n8q, 4));
  const r = readNumber(header, 8 + n8q, n8r);
  const at = 8 + n8q + n8r;
  const bodyView = new DataView(body.buffer, body.byteOffset, body.byteLength);
  const total = bodyView.getUint32(0, true);
  const coefficients: string[] = [];
  for (let i = 0, p = 4; i < total; i++, p += 44) {
    const [matrix, constraint, signal] = [0, 4, 8].map((k) => bodyView.getUint32(p + k, true));
    coefficients.push(`${matrix},${constraint},${signal},${readNumber(body, p + 12, 32)}`);
  }
  return {
    protocol: Number(readNumber(first, 0, 4)),
    q,
    r,
    variables: Number(readNumber(header, at, 4)),
    publicInputs: Number(readNumber(header, at + 4, 4)),
    domainSize: Number(readNumber(header, at + 8, 4)),
    coefficients,
  };
}

/**
 * What section 4 must hold for a system: the A terms (matrix 0) and B terms (matrix 1) of
 * every constraint times R^2 mod r, then, for the constant and each public input, a row of
 * its own with A = that signal and the value R^2.
 */
function expectedCoefficients(system: R1cs, r: bigint): string[] {
  const scale = ((1n << 256n) % r) ** 2n % r;
  const out: string[] = [];
  system.constraints.forEach(({ a, b }, row) => {
    for (const [wire, value] of a) out.push(`0,${row},${wire},${(value * scale) % r}`);
    for (const [wire, value] of b) out.push(`1,${row},${wire},${(value * scale) % r}`);
  });
  const publicSignals = system.publicOutputs + system.publicInputs;
  for (let signal = 0; signal <= publicSignals; signal++) {
    out.push(`0,${system.constraints.length + signal},${signal},${scale}`);
  }
  return out;
}

/** The disagreements between a key and a system; empty when the key belongs to the system. */
function disagreements(key: ZkeyFile, system: R1cs): string[] {
  const out: string[] = [];
  if (key.protocol !== 1) out.push("protocol is not Groth16");
  if (key.r !== system.prime) out.push("scalar field differs");
  if (key.variables !== system.wires) out.push("nVars differs");
  if (key.publicInputs !== system.publicOutputs + system.publicInputs) out.push("nPublic differs");
  const rows = system.constraints.length + key.publicInputs + 1;
  if (key.domainSize < rows) out.push("domain is smaller than the rows");
  const want = expectedCoefficients(system, system.prime).sort();
  const have = [...key.coefficients].sort();
  if (want.length !== have.length) out.push("number of coefficients differs");
  else if (want.some((entry, i) => entry !== have[i])) out.push("a coefficient differs");
  return out;
}

describe.each(BOX_SIDES)("the proving key for box side %i", (box: Box) => {
  const system = readR1cs(keyPath(box, "r1cs"));
  const key = readZkey(new Uint8Array(readFileSync(keyPath(box, "zkey"))));

  it(`belongs to the constraint system beside it (${NAMES[box]})`, () => {
    expect(key.protocol).toBe(1);
    expect(key.variables).toBe(system.wires);
    expect(key.publicInputs).toBe(system.publicOutputs + system.publicInputs);
    // Spec 15.3: two chunks for the wallet, then the givens in chunks of 31 bytes.
    expect(key.publicInputs).toBe(2 + Math.ceil(box ** 4 / 31));
    expect(key.r).toBe(system.prime);
    expect(disagreements(key, system)).toEqual([]);
  });

  it("is refused when one coefficient differs, a signal differs or a coefficient is missing", () => {
    const edit = (change: (coefficients: string[]) => void): ZkeyFile => {
      const coefficients = [...key.coefficients];
      change(coefficients);
      return { ...key, coefficients };
    };
    const middle = Math.floor(key.coefficients.length / 2);
    const [matrix, row, signal, value] = (key.coefficients[middle] as string).split(",");
    const altered = edit((c) => {
      c[middle] = `${matrix},${row},${signal},${BigInt(value as string) + 1n}`;
    });
    expect(disagreements(altered, system)).toEqual(["a coefficient differs"]);
    const moved = edit((c) => {
      c[middle] = `${matrix},${row},${Number(signal) + 1},${value}`;
    });
    expect(disagreements(moved, system)).toEqual(["a coefficient differs"]);
    const dropped = edit((c) => {
      c.splice(middle, 1);
    });
    expect(disagreements(dropped, system)).toEqual(["number of coefficients differs"]);
    // The first and last coefficient too, so that no end of the section is left out.
    for (const at of [0, key.coefficients.length - 1]) {
      const [m, c, s, v] = (key.coefficients[at] as string).split(",");
      const end = edit((list) => {
        list[at] = `${m},${c},${s},${BigInt(v as string) ^ 1n}`;
      });
      expect(disagreements(end, system), `coefficient ${at}`).toEqual(["a coefficient differs"]);
    }
    // And a key whose header counts do not match.
    expect(disagreements({ ...key, variables: key.variables + 1 }, system)).toEqual([
      "nVars differs",
    ]);
    expect(disagreements({ ...key, publicInputs: key.publicInputs - 1 }, system)).toContain(
      "nPublic differs",
    );
  });
});

describe("the proving keys of different sizes", () => {
  it("do not belong to each other's systems", () => {
    const key = readZkey(new Uint8Array(readFileSync(keyPath(2, "zkey"))));
    for (const other of [3, 4] as const) {
      expect(disagreements(key, readR1cs(keyPath(other, "r1cs"))).length).toBeGreaterThan(0);
    }
  });
});
