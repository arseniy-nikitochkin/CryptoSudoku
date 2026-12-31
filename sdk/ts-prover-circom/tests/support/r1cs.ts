/**
 * A reader and an evaluator of Circom's `.r1cs` files, for tests that set
 * witnesses the witness program refuses to make. Written from the iden3 format:
 * header "r1cs", a version, then sections: 1 is the header, 2 the constraints.
 */

import { readFileSync } from "node:fs";

/** Terms of a linear combination: a wire and its coefficient. */
type Combination = readonly (readonly [wire: number, coefficient: bigint])[];

export interface Constraint {
  readonly a: Combination;
  readonly b: Combination;
  readonly c: Combination;
}

export interface R1cs {
  readonly prime: bigint;
  readonly wires: number;
  readonly publicOutputs: number;
  readonly publicInputs: number;
  readonly privateInputs: number;
  readonly constraints: readonly Constraint[];
}

export function readR1cs(path: URL | string): R1cs {
  const file = readFileSync(path);
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  if (file.subarray(0, 4).toString("latin1") !== "r1cs") throw new Error("not an r1cs file");
  if (view.getUint32(4, true) !== 1) throw new Error("another version");
  const sections = view.getUint32(8, true);
  const found = new Map<number, [start: number, size: number]>();
  let offset = 12;
  for (let i = 0; i < sections; i++) {
    const type = view.getUint32(offset, true);
    const size = Number(view.getBigUint64(offset + 4, true));
    found.set(type, [offset + 12, size]);
    offset += 12 + size;
  }
  const header = found.get(1);
  const body = found.get(2);
  if (header === undefined || body === undefined) throw new Error("a section is missing");

  let at = header[0];
  const n8 = view.getUint32(at, true);
  at += 4;
  const prime = readField(view, at, n8);
  at += n8;
  const wires = view.getUint32(at, true);
  const publicOutputs = view.getUint32(at + 4, true);
  const publicInputs = view.getUint32(at + 8, true);
  const privateInputs = view.getUint32(at + 12, true);
  const count = view.getUint32(at + 24, true);

  at = body[0];
  const combination = (): Combination => {
    const terms = view.getUint32(at, true);
    at += 4;
    const out: [number, bigint][] = [];
    for (let i = 0; i < terms; i++) {
      out.push([view.getUint32(at, true), readField(view, at + 4, n8)]);
      at += 4 + n8;
    }
    return out;
  };
  const constraints: Constraint[] = [];
  for (let i = 0; i < count; i++)
    constraints.push({ a: combination(), b: combination(), c: combination() });
  if (at !== body[0] + body[1]) throw new Error("the constraints do not fill their section");
  return { prime, wires, publicOutputs, publicInputs, privateInputs, constraints };
}

function readField(view: DataView, at: number, length: number): bigint {
  let value = 0n;
  for (let i = length - 1; i >= 0; i--) value = (value << 8n) | BigInt(view.getUint8(at + i));
  return value;
}

type Step = {
  readonly constraint: number;
  readonly wire: number;
  /** The factor the wire is in; the wire is in no other. */
  readonly side: "a" | "b" | "c";
};

/**
 * Completes a witness from its inputs: every wire that is not an input is
 * determined by the one constraint in which it is the only wire not known yet,
 * which is how the circuit defines it (a product, or an inverse). The order is
 * worked out once from the structure.
 */
export class Solver {
  readonly #system: R1cs;
  readonly #steps: Step[] = [];
  readonly #inverses = new Map<bigint, bigint>();

  constructor(system: R1cs) {
    this.#system = system;
    const inputs = 1 + system.publicOutputs + system.publicInputs + system.privateInputs;
    const known = new Uint8Array(system.wires);
    known.fill(1, 0, inputs);
    const used = new Uint8Array(system.constraints.length);
    for (let progress = true; progress; ) {
      progress = false;
      system.constraints.forEach((constraint, index) => {
        if (used[index]) return;
        const unknown = new Set<number>();
        for (const side of [constraint.a, constraint.b, constraint.c]) {
          for (const [wire] of side) if (!known[wire]) unknown.add(wire);
        }
        if (unknown.size !== 1) return;
        const [wire] = [...unknown] as [number];
        const where = (["a", "b", "c"] as const).filter((side) =>
          constraint[side].some(([w]) => w === wire),
        );
        if (where.length !== 1) return;
        this.#steps.push({ constraint: index, wire, side: where[0] as "a" | "b" | "c" });
        known[wire] = 1;
        used[index] = 1;
        progress = true;
      });
    }
    const left = known.reduce((n, k) => n + (k ? 0 : 1), 0);
    if (left !== 0) throw new Error(`${left} wires cannot be derived from the inputs`);
  }

  /** The inputs are the public wires, then the private ones, in the circuit's order. */
  witness(inputs: readonly bigint[]): bigint[] {
    const { prime } = this.#system;
    const wires = new Array<bigint>(this.#system.wires).fill(0n);
    wires[0] = 1n;
    inputs.forEach((value, i) => {
      wires[1 + i] = ((value % prime) + prime) % prime;
    });
    for (const { constraint: index, wire, side } of this.#steps) {
      const constraint = this.#system.constraints[index] as Constraint;
      const rest = (terms: Combination) => this.#combine(terms, wires, wire);
      const coefficient = (terms: Combination) =>
        terms.reduce((sum, [w, c]) => (w === wire ? sum + c : sum), 0n) % prime;
      const mod = (x: bigint) => ((x % prime) + prime) % prime;
      if (side === "c") {
        const product = this.#combine(constraint.a, wires) * this.#combine(constraint.b, wires);
        wires[wire] = mod(
          (product - rest(constraint.c)) * this.#inverse(coefficient(constraint.c)),
        );
      } else {
        const other = this.#combine(side === "a" ? constraint.b : constraint.a, wires);
        const mine = side === "a" ? constraint.a : constraint.b;
        if (other === 0n) {
          // Nothing determines the wire; the constraint decides whether this is allowed.
          wires[wire] = 0n;
        } else {
          const target = mod(this.#combine(constraint.c, wires) * this.#inverse(other));
          wires[wire] = mod((target - rest(mine)) * this.#inverse(coefficient(mine)));
        }
      }
    }
    return wires;
  }

  /** The constraints that the witness does not satisfy. */
  failing(wires: readonly bigint[]): number[] {
    const out: number[] = [];
    this.#system.constraints.forEach((constraint, index) => {
      const left = this.#combine(constraint.a, wires) * this.#combine(constraint.b, wires);
      if (left % this.#system.prime !== this.#combine(constraint.c, wires)) out.push(index);
    });
    return out;
  }

  #combine(terms: Combination, wires: readonly bigint[], skip = -1): bigint {
    let sum = 0n;
    for (const [wire, coefficient] of terms)
      if (wire !== skip) sum += coefficient * (wires[wire] as bigint);
    return sum % this.#system.prime;
  }

  #inverse(value: bigint): bigint {
    const cached = this.#inverses.get(value);
    if (cached !== undefined) return cached;
    const { prime } = this.#system;
    let [a, b, x, y] = [((value % prime) + prime) % prime, prime, 1n, 0n];
    while (b !== 0n) {
      const q = a / b;
      [a, b] = [b, a - q * b];
      [x, y] = [y, x - q * y];
    }
    const out = ((x % prime) + prime) % prime;
    this.#inverses.set(value, out);
    return out;
  }
}
