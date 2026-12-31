// The extra compute of scheme 4 in the SDK's limit (spec 15.16 "Cost"): units above the Groth16 rows
// by board size, from the rows of `docs/compute.md` (382,487 and 409,138 against 90,191 and 100,437)
// plus the variation by proof, rounded up. Every exact check of the extra reads it from here.
// The checks of relation (above Groth16, above the verifier's own cost of spec 15.16, below 1.4
// million) do not use it.

export const PLONK_EXTRA_UNITS = { 2: 295_000, 3: 311_000 } as const;

/** Spec 15.16 "First steps": the built verifier alone, compiled into a small program. */
export const PLONK_VERIFIER_ALONE_UNITS = { 2: 378_000, 3: 405_000 } as const;

/** `docs/compute.md`, `submit_proof_sol` of scheme 4 (PLONK, gnark), 4x4 and 9x9. */
export const DOCS_PLONK_SUBMIT_SOL = { 2: 382_487, 3: 409_138 } as const;
