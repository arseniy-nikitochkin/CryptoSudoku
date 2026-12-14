//! Toolchain smoke test, replaced by real tests from milestone M2.
//!
//! Mollusk and LiteSVM each pin versions of the Solana runtime crates. This
//! test fails to compile if the pinned versions stop resolving together.

#[test]
fn mollusk_and_litesvm_load_together() {
    let _mollusk = mollusk_svm::Mollusk::default();
    let _svm = litesvm::LiteSVM::new();
}
