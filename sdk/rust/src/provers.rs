//! Proof schemes and provers (spec 7.5 "Provers", 15.2). The table holds the schemes this SDK
//! knows. A prover is registered by the caller with
//! [`ClientBuilder::prover`](crate::ClientBuilder::prover); the native prover of scheme 1 is behind
//! the crate feature `arkworks`, that of scheme 5 behind `plonky3`.

use std::fmt;

use solana_address::Address;

use crate::abort::AbortSignal;
use crate::error::{Error, ProverError, Result};

/// One scheme of the table (spec 7.5 "Creating", 15.2 "Scheme ids").
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProofScheme {
    /// The id stored in the Bounty's `scheme`, from 1 to 65,535.
    pub id: u16,
    /// Its proof system and toolchain.
    pub name: &'static str,
    /// The board sizes it has keys for, by box side.
    pub box_sides: &'static [u8],
    /// Whether its keys come from a setup run by one party (spec 15.6): whoever ran it could have
    /// kept its secrets and forge proofs, so a bounty that accepts the scheme is not safe for real
    /// funds.
    pub one_party_setup: bool,
    /// Whether its proof is too large for one transaction (spec 7.5 "Proofs that are uploaded"):
    /// `solve` then writes it to an upload account first, in about 50 transactions.
    pub uploaded: bool,
}

impl ProofScheme {
    /// Whether it has keys for boards of this box side.
    pub fn supports(&self, box_side: u8) -> bool {
        self.box_sides.contains(&box_side)
    }
}

/// The id of the STARK scheme (spec 15.17).
pub(crate) const STARK_SCHEME: u16 = 5;

/// The schemes this SDK knows. Whether the deployed program accepts one is the program's answer.
pub const PROOF_SCHEMES: &[ProofScheme] = &[
    ProofScheme {
        id: 1,
        name: "Groth16 over BLS12-381, arkworks",
        box_sides: &[2, 3, 4],
        one_party_setup: true,
        uploaded: false,
    },
    ProofScheme {
        id: 2,
        name: "Groth16 over BLS12-381, gnark",
        box_sides: &[2, 3, 4],
        one_party_setup: true,
        uploaded: false,
    },
    ProofScheme {
        id: 3,
        name: "Groth16 over BLS12-381, Circom",
        box_sides: &[2, 3, 4],
        one_party_setup: true,
        uploaded: false,
    },
    ProofScheme {
        id: 4,
        name: "PLONK over BLS12-381, gnark",
        box_sides: &[2, 3],
        one_party_setup: false,
        uploaded: false,
    },
    ProofScheme {
        id: STARK_SCHEME,
        name: "STARK with hashes only, Plonky3",
        box_sides: &[2],
        one_party_setup: false,
        uploaded: true,
    },
];

/// The schemes this SDK has a prover for, behind a crate feature: scheme 1 with `ArkworksGroth16`
/// and scheme 5 with `Plonky3Stark`. Any other scheme of the table can only be proved in a browser
/// or with the TypeScript SDK (spec 15.2, "Rust SDK"; 15.14 to 15.16).
const NATIVE_PROVERS: &[u16] = &[1, STARK_SCHEME];

/// Whether this SDK has a prover for the scheme.
pub(crate) fn has_native_prover(id: u16) -> bool {
    NATIVE_PROVERS.contains(&id)
}

/// The scheme with this id, or `None` when the table has none.
pub fn proof_scheme(id: u16) -> Option<&'static ProofScheme> {
    PROOF_SCHEMES.iter().find(|scheme| scheme.id == id)
}

/// The scheme, refused when the table does not have it for this box side.
pub(crate) fn check_scheme(id: u16, box_side: u8) -> Result<&'static ProofScheme> {
    let refuse = |message: String| Error::UnsupportedScheme {
        scheme: id,
        box_side,
        message,
    };
    let scheme = proof_scheme(id)
        .ok_or_else(|| refuse(format!("Scheme {id} is not a proof scheme this SDK knows.")))?;
    if !scheme.supports(box_side) {
        return Err(refuse(format!(
            "Scheme {id} ({}) has no key for a board of box side {box_side}.",
            scheme.name
        )));
    }
    Ok(scheme)
}

/// What a prover proves (spec 15.3): the givens and the wallet are public, the solution is not.
///
/// `Debug` leaves out the solution.
#[derive(Clone, Copy)]
pub struct ProveInput<'a> {
    /// The board's box side: 2, 3 or 4.
    pub box_side: u8,
    /// The givens, one byte per cell, row by row, 0 for an empty cell.
    pub givens: &'a [u8],
    /// The solution, one byte per cell, row by row, from 1 to the board's side.
    pub solution: &'a [u8],
    /// The wallet the proof is made for: only this wallet can be paid with it.
    pub wallet: Address,
    /// Aborted when the call is. A prover may stop early and return [`ProverError::Aborted`]; the
    /// call ends at once either way.
    pub abort: &'a AbortSignal,
}

impl fmt::Debug for ProveInput<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ProveInput")
            .field("box_side", &self.box_side)
            .field("givens", &self.givens)
            .field("wallet", &self.wallet)
            .finish_non_exhaustive()
    }
}

/// Turns a statement into the bytes of a proof for one scheme (spec 7.5 "Provers"). `solve` runs
/// it on a thread of its own, so that an abort ends the call at once.
pub trait SolutionProver: Send + Sync {
    /// The scheme id (spec 15.2).
    fn scheme(&self) -> u16;

    /// Whether it proves boards of this box side.
    fn supports(&self, box_side: u8) -> bool;

    /// The proof. It refuses a proving key whose SHA-256 is not the one it carries for the scheme
    /// and board size, and takes fresh randomness from the operating system for each proof.
    ///
    /// # Errors
    ///
    /// A [`ProverError`], which `solve` returns as [`Error::Prover`](crate::Error::Prover).
    fn prove(&self, input: ProveInput<'_>) -> std::result::Result<Vec<u8>, ProverError>;
}
