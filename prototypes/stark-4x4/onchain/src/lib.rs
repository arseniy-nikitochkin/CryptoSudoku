//! Two verifiers of the 4x4 sudoku STARK as a Solana program, to measure what they cost. Not
//! the program: the proof is in an account that nothing binds to its signer.
//!
//! `OWN` as the first byte runs `verifier`, written for this statement; the givens (16) follow.
//! Its accounts are those below, with the proof in the layout of `stark_4x4::flat`.
//!
//! Without it, Plonky3's own verifier runs. It needs far more than a transaction's compute
//! limit, so it runs only in Mollusk with the limit raised.
//!
//! Its instruction data: log2 of the rows, log2 of the blowup, the queries, the grinding bits,
//! log2 of the folding arity, log2 of the final polynomial's length; then the givens (16).
//! Accounts: the wallet; an account whose data is the proof.

use pinocchio::{error::ProgramError, AccountView, Address, ProgramResult};
use stark_4x4::{
    config::{config, Params, Proof},
    public_inputs, SudokuAir,
};

pub mod verifier;

pinocchio::program_entrypoint!(process_instruction);

/// The proof cannot be read.
pub const UNREADABLE: u32 = 1;
/// The verifier refused the proof.
pub const REFUSED: u32 = 2;

pub fn process_instruction(
    program_id: &Address,
    accounts: &mut [AccountView],
    data: &[u8],
) -> ProgramResult {
    if data == [OPERATIONS] {
        return operations(program_id);
    }
    let [wallet, proof, ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    if let Some((&OWN, givens)) = data.split_first() {
        let givens = givens
            .try_into()
            .map_err(|_| ProgramError::InvalidInstructionData)?;
        let proof = proof.try_borrow()?;
        return verifier::verify(wallet.address().as_array(), givens, words(&proof)?)
            .map_err(ProgramError::Custom);
    }
    let (&[log_rows, log_blowup, queries, query_pow, log_arity, log_final], givens) = data
        .split_first_chunk::<6>()
        .ok_or(ProgramError::InvalidInstructionData)?;
    let givens: &[u8; 16] = givens
        .try_into()
        .map_err(|_| ProgramError::InvalidInstructionData)?;
    let params = Params {
        log_rows: log_rows.into(),
        log_blowup: log_blowup.into(),
        queries: queries.into(),
        query_pow: query_pow.into(),
        log_arity: log_arity.into(),
        log_final: log_final.into(),
    };
    let proof: Proof =
        postcard::from_bytes(&proof.try_borrow()?).map_err(|_| ProgramError::Custom(UNREADABLE))?;
    units();
    let inputs = public_inputs(wallet.address().as_array(), givens);
    p3_uni_stark::verify(&config(params, [0; 32]), &SudokuAir, &proof, &inputs)
        .map_err(|_| ProgramError::Custom(REFUSED))
}

/// First byte that runs `verifier`.
pub const OWN: u8 = 254;

/// The proof's bytes as words. The runtime aligns account data to 8 bytes.
fn words(bytes: &[u8]) -> Result<&[u32], ProgramError> {
    // SAFETY: every bit pattern is a u32, and `align_to` puts only aligned, whole words within
    // `bytes` into the middle slice.
    match unsafe { bytes.align_to::<u32>() } {
        ([], words, []) => Ok(words),
        _ => Err(ProgramError::Custom(verifier::WRONG_LENGTH)),
    }
}

/// Instruction data that runs `operations` instead of the verifier.
pub const OPERATIONS: u8 = 255;

/// Logs the compute units before and after 100 of each operation a verifier is made of.
fn operations(seed: &Address) -> ProgramResult {
    use core::hint::black_box;
    use p3_field::{BasedVectorSpace, Field, PrimeCharacteristicRing};
    use stark_4x4::{
        config::{sha256, Challenge},
        Val,
    };
    let byte = |i: usize| Val::from_u8(seed.as_array()[i]);
    let a = Challenge::from_basis_coefficients_fn(byte);
    let b = black_box(byte(5));
    let mut x = black_box(a);
    units();
    (0..100).for_each(|_| x = black_box(x * a));
    units();
    (0..100).for_each(|_| x = black_box(x * b));
    units();
    (0..100).for_each(|_| x = black_box(x + a));
    units();
    (0..100).for_each(|_| x = black_box(x.inverse()));
    units();
    let mut block = [1u8; 128];
    for _ in 0..100 {
        let digest = sha256(black_box(&block[..64]));
        block[..32].copy_from_slice(&digest);
    }
    units();
    for _ in 0..100 {
        let digest = sha256(black_box(&block));
        block[..32].copy_from_slice(&digest);
    }
    units();
    let _ = black_box((x, block));
    Ok(())
}

fn units() {
    #[cfg(target_os = "solana")]
    // SAFETY: the syscall takes no arguments and only writes to the log.
    unsafe {
        solana_define_syscall::definitions::sol_log_compute_units_()
    }
}

/// An allocator over the largest heap a transaction can ask for, 256 KiB. Freed blocks are
/// used again: Plonky3's verifier needs more than 256 KiB when nothing is freed.
#[cfg(target_os = "solana")]
mod heap {
    use core::alloc::{GlobalAlloc, Layout};

    const START: usize = 0x3_0000_0000;
    const LEN: usize = 256 * 1024;
    /// The next unused address, then one list of free blocks per power of two.
    const HEADER: usize = 8 * 32;

    struct Lists;

    fn class(layout: Layout) -> u32 {
        layout
            .size()
            .max(layout.align())
            .max(8)
            .next_power_of_two()
            .trailing_zeros()
    }

    // SAFETY: the runtime maps LEN bytes at START, zeroed, for this single-threaded program
    // when the heap is raised to LEN. A block has the size of its class, a power of two of at
    // least 8 bytes and at least the layout's size and alignment. A new block starts at the next
    // unused address aligned to its size and ends within the heap; a freed one goes to its
    // class's list, linked through its first word, and leaves the list when it is used again.
    // So no two live blocks overlap.
    unsafe impl GlobalAlloc for Lists {
        unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
            let class = class(layout) as usize;
            if class >= 18 {
                return core::ptr::null_mut();
            }
            let head = (START + 8 * (class + 1)) as *mut usize;
            if *head != 0 {
                let block = *head;
                *head = *(block as *const usize);
                return block as *mut u8;
            }
            let next = START as *mut usize;
            let size = 1 << class;
            let start = ((*next).max(START + HEADER) + size - 1) & !(size - 1);
            if start + size > START + LEN {
                return core::ptr::null_mut();
            }
            *next = start + size;
            start as *mut u8
        }
        unsafe fn dealloc(&self, block: *mut u8, layout: Layout) {
            let head = (START + 8 * (class(layout) as usize + 1)) as *mut usize;
            *(block as *mut usize) = *head;
            *head = block as usize;
        }
    }

    #[global_allocator]
    static HEAP: Lists = Lists;
}
