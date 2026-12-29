//! The commitment of a solution: what a commit puts on chain and a reveal must match.

use solana_address::Address;

/// The commitment to `solution` by `solver` on `bounty`:
/// `SHA-256("sudoku-bounty/commit/v1" || bounty || solver || solution)`.
pub fn compute_commitment(bounty: &Address, solver: &Address, solution: &[u8]) -> [u8; 32] {
    solana_sha256_hasher::hashv(&[
        sudoku_core::COMMIT_DOMAIN,
        bounty.as_ref(),
        solver.as_ref(),
        solution,
    ])
    .to_bytes()
}
