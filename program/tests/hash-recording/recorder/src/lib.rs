//! Takes the place of `solana-sha256-hasher` in the test crate that compiles
//! the program's PLONK verifier, so the test sees every hash the verifier takes:
//! the bytes that went in and the 32 that came out. `hashv` is the one function
//! the verifier calls.

use sha2::{Digest, Sha256};
use std::cell::RefCell;

/// The result of a hash, with the one method the verifier uses.
pub struct Hash([u8; 32]);

impl Hash {
    pub fn to_bytes(&self) -> [u8; 32] {
        self.0
    }
}

/// One call: everything hashed, joined, and the output.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Call {
    pub input: Vec<u8>,
    pub output: [u8; 32],
}

thread_local! {
    static CALLS: RefCell<Vec<Call>> = const { RefCell::new(Vec::new()) };
}

pub fn hashv(parts: &[&[u8]]) -> Hash {
    let mut sha = Sha256::new();
    for p in parts {
        sha.update(p);
    }
    let output: [u8; 32] = sha.finalize().into();
    CALLS.with(|c| {
        c.borrow_mut().push(Call {
            input: parts.concat(),
            output,
        })
    });
    Hash(output)
}

/// The calls since the last `take`, in order.
pub fn take() -> Vec<Call> {
    CALLS.with(|c| std::mem::take(&mut *c.borrow_mut()))
}
