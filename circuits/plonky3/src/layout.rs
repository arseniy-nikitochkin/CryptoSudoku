//! The converter from Plonky3's proof to the layout the program reads (spec 15.17,
//! "Proof"): 32-bit little-endian words, field elements in the form Plonky3 stores
//! and hashes them in.
//!
//! 1. The roots of the trace, the quotient and the random polynomial, 8 words each.
//! 2. The values opened at the out-of-domain point: random, trace, quotient chunks, each
//!    followed by its 4 masks. 92 extension elements.
//! 3. The three folding roots, the final polynomial (4 words) and the grinding witness.
//! 4. Per query, 256 words: the rows of random, trace and the quotient chunks, each with its 8
//!    words of salt; then, per folding round, the row without the value the verifier computes
//!    itself, and 8 words of salt.
//! 5. The sibling digests of the six trees, in the same order.
use crate::{
    air::Val,
    config::{Challenge, Proof, QUERIES},
};
use p3_field::{BasedVectorSpace, PrimeField32};

fn base(out: &mut Vec<u32>, values: &[Val]) {
    out.extend(values.iter().map(|v| v.to_unique_u32()));
}

fn extension(out: &mut Vec<u32>, values: &[Challenge]) {
    values
        .iter()
        .for_each(|v| base(out, v.as_basis_coefficients_slice()));
}

fn digest(out: &mut Vec<u32>, digest: &[u8; 32]) {
    out.extend(
        digest
            .chunks(4)
            .map(|c| u32::from_le_bytes(c.try_into().unwrap())),
    );
}

/// The proof as the program reads it. `proof` must be one of this configuration.
pub fn proof_bytes(proof: &Proof) -> Vec<u8> {
    let mut out = Vec::new();
    let (masks, fri) = &proof.opening_proof;
    let commitments = &proof.commitments;
    for root in [
        &commitments.trace,
        &commitments.quotient_chunks,
        commitments.random.as_ref().unwrap(),
    ] {
        digest(&mut out, &root.roots()[0]);
    }

    let opened = &proof.opened_values;
    extension(&mut out, opened.random.as_ref().unwrap());
    extension(&mut out, &masks[0][0][0]);
    extension(&mut out, &opened.trace_local);
    extension(&mut out, &masks[1][0][0]);
    for (chunk, mask) in opened.quotient_chunks.iter().zip(&masks[2]) {
        extension(&mut out, chunk);
        extension(&mut out, &mask[0]);
    }

    for root in &fri.commit_phase_commits {
        digest(&mut out, &root.roots()[0]);
    }
    extension(&mut out, &fri.final_poly);
    base(&mut out, &[fri.query_pow_witness]);

    for q in 0..QUERIES {
        for tree in &fri.input_openings {
            for (row, salt) in tree.opened_values[q].iter().zip(&tree.opening_proof.0[q]) {
                base(&mut out, row);
                base(&mut out, salt);
            }
        }
        for round in &fri.commit_phase_openings {
            extension(&mut out, &round.sibling_values[q]);
            round.opening_proof.0[q]
                .iter()
                .for_each(|salt| base(&mut out, salt));
        }
    }
    let input = fri.input_openings.iter().map(|t| &t.opening_proof.1);
    let folds = fri.commit_phase_openings.iter().map(|t| &t.opening_proof.1);
    for sibling in input.chain(folds).flat_map(|paths| &paths.sibling_hashes) {
        digest(&mut out, sibling);
    }
    out.iter().flat_map(|word| word.to_le_bytes()).collect()
}
