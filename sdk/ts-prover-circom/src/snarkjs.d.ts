/** The part of snarkjs 0.8.1 that this package uses. It ships no types. */
declare module "snarkjs" {
  /** A path, or the contents of the file. */
  type Source = string | Uint8Array;
  type Numbers = readonly (bigint | number)[];
  type G1 = readonly [x: string, y: string, z: string];
  type G2 = readonly [
    x: readonly [c0: string, c1: string],
    y: readonly [c0: string, c1: string],
    z: readonly [c0: string, c1: string],
  ];

  export interface Groth16Proof {
    readonly pi_a: G1;
    readonly pi_b: G2;
    readonly pi_c: G1;
  }

  export interface Groth16VerifyingKey {
    readonly vk_alpha_1: G1;
    readonly vk_beta_2: G2;
    readonly vk_gamma_2: G2;
    readonly vk_delta_2: G2;
    readonly IC: readonly G1[];
  }

  export const groth16: {
    fullProve(
      input: Readonly<Record<string, Numbers>>,
      wasm: Source,
      zkey: Source,
      logger?: undefined,
      witnessOptions?: undefined,
      proverOptions?: { readonly singleThread?: boolean },
    ): Promise<{ readonly proof: Groth16Proof; readonly publicSignals: readonly string[] }>;
    verify(
      key: Groth16VerifyingKey,
      publicSignals: readonly string[],
      proof: Groth16Proof,
    ): Promise<boolean>;
  };

  export interface Group {
    /** The generator. */
    readonly g: Uint8Array;
    fromObject(point: readonly unknown[]): Uint8Array;
    eq(a: Uint8Array, b: Uint8Array): boolean;
    neg(point: Uint8Array): Uint8Array;
    isValid(point: Uint8Array): boolean;
    isZero(point: Uint8Array): boolean;
    timesScalar(point: Uint8Array, scalar: bigint): Uint8Array;
  }

  export interface Curve {
    readonly r: bigint;
    readonly G1: Group;
    readonly G2: Group;
    terminate(): Promise<void>;
  }

  export const curves: { getCurveFromName(name: "bls12381"): Promise<Curve> };

  export const powersOfTau: {
    newAccumulator(curve: Curve, power: number, output: string): Promise<unknown>;
    contribute(input: string, output: string, name: string, entropy: string): Promise<unknown>;
    preparePhase2(input: string, output: string): Promise<unknown>;
  };

  export const zKey: {
    newZKey(r1cs: string, powersOfTau: string, output: string): Promise<unknown>;
    contribute(input: string, output: string, name: string, entropy: string): Promise<unknown>;
    exportVerificationKey(zkey: Source): Promise<Groth16VerifyingKey>;
  };
}
