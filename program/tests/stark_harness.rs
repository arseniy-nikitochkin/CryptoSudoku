//! The STARK verifier alone in SBF (spec 15.13 "Verifier", 15.17): `program/tests/verifier-harness`
//! compiles the program's `stark.rs` and takes the parameters and the proof from accounts.
//! Same verdicts as the host on valid and damaged proofs, the compute units over 20 proofs,
//! and a wrong parameters file is `InvalidVerifyingKey` (step 1, which no proof can reach).
//!
//! Build the harness first: `cargo build-sbf --manifest-path
//! program/tests/verifier-harness/Cargo.toml --tools-version v1.57 --sbf-out-dir
//! target/deploy-harness`.

mod stark_support;

use mollusk_svm::{program::loader_keys::LOADER_V3, result::InstructionResult, Mollusk};
use solana_account::Account;
use solana_address::Address;
use solana_instruction::{AccountMeta, Instruction};
use stark_support::*;

fn harness() -> Mollusk {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../target/deploy-harness/verifier_harness.so"
    );
    let elf = std::fs::read(path).unwrap_or_else(|e| panic!("{path}: {e}; build the harness"));
    let mut m = Mollusk::default();
    m.add_program_with_loader_and_elf(&Address::from([0x5a; 32]), &LOADER_V3, &elf);
    m.compute_budget.compute_unit_limit = 1_400_000;
    m
}

fn account(data: &[u8]) -> Account {
    Account {
        lamports: 1_000_000_000,
        data: data.to_vec(),
        owner: Address::default(),
        executable: false,
        rent_epoch: 0,
    }
}

fn run(
    m: &Mollusk,
    parameters: &[u8],
    wallet: &[u8; 32],
    givens: &[u8; 16],
    proof: &[u8],
) -> InstructionResult {
    let (a, b) = (Address::from([0x11; 32]), Address::from([0x22; 32]));
    let mut data = vec![0xff, 0xff];
    data.extend_from_slice(wallet);
    data.extend_from_slice(givens);
    let ix = Instruction {
        program_id: Address::from([0x5a; 32]),
        accounts: vec![
            AccountMeta::new_readonly(a, false),
            AccountMeta::new_readonly(b, false),
        ],
        data,
    };
    m.process_instruction(&ix, &[(a, account(parameters)), (b, account(proof))])
}

fn code(r: &InstructionResult) -> Result<(), u32> {
    use solana_instruction::error::InstructionError;
    match &r.raw_result {
        Ok(()) => Ok(()),
        Err(InstructionError::Custom(c)) => Err(*c),
        Err(other) => panic!("not a custom error: {other:?}"),
    }
}

#[test]
fn the_same_verdicts_as_the_host_on_valid_and_damaged_proofs_and_the_compute_units() {
    let m = harness();
    let mut units = vec![];
    // 20 valid proofs: the six cases and fourteen more.
    let mut all: Vec<Case> = vec![];
    for n in 0..20u8 {
        all.push(make_case(n));
    }
    for (n, case) in all.iter().enumerate() {
        let r = run(
            &m,
            params_body(),
            &case.wallet,
            &case.board.givens,
            &case.proof,
        );
        assert_eq!(code(&r), Ok(()), "proof {n}");
        assert_eq!(verdict_of(case, &case.proof), Ok(()));
        units.push(r.compute_units_consumed);
    }
    println!(
        "stark harness compute units over {} proofs: min {} max {}",
        units.len(),
        units.iter().min().unwrap(),
        units.iter().max().unwrap()
    );
    // Damaged proofs: the host's verdict and the harness's agree, word by word over a spread.
    let case = &all[0];
    let words = case.proof.len() / 4;
    let mut damaged: Vec<Vec<u8>> = vec![];
    for w in (0..words)
        .step_by(97)
        .chain([0, 24, 415, 416, 420, 421, 6052, 6053, words - 1])
    {
        let mut p = case.proof.clone();
        let v = word(&p, w) ^ (1 << (w % 32));
        set_word(&mut p, w, v);
        damaged.push(p);
    }
    let mut short = case.proof.clone();
    short.truncate(short.len() - 32);
    damaged.push(short);
    let mut long = case.proof.clone();
    long.extend([0; 32]);
    damaged.push(long);
    damaged.push(case.proof[..case.proof.len() - 4].to_vec());
    damaged.push(case.proof[..FIXED_BYTES].to_vec());
    damaged.push(vec![]);
    let mut noncanonical = case.proof.clone();
    set_word(&mut noncanonical, OPENED_AT, u32::MAX);
    damaged.push(noncanonical);
    for (i, p) in damaged.iter().enumerate() {
        let host = verdict_of(case, p);
        let r = run(&m, params_body(), &case.wallet, &case.board.givens, p);
        assert_eq!(code(&r), host, "damaged proof {i}");
        assert!(host.is_err());
    }
    // Another wallet and other givens.
    let mut other = case.wallet;
    other[9] ^= 1;
    assert_eq!(
        code(&run(
            &m,
            params_body(),
            &other,
            &case.board.givens,
            &case.proof
        )),
        Err(INVALID_PROOF)
    );
    let mut givens = case.board.givens;
    givens[5] = (givens[5] + 1) % 5;
    assert_eq!(
        code(&run(&m, params_body(), &case.wallet, &givens, &case.proof)),
        Err(INVALID_PROOF)
    );
    // The proof in an account starts where the account's data start: aligned.
}

#[test]
fn a_wrong_parameters_file_is_an_invalid_verifying_key_in_sbf_before_the_proof_is_read() {
    let m = harness();
    let case = first();
    let body = params_body();
    let mut longer = body.to_vec();
    longer.push(0);
    let files: [&[u8]; 5] = [
        &[],
        &body[..PARAMS_LEN - 1],
        &longer,
        &body[1..],
        params_file(),
    ];
    for (i, file) in files.iter().enumerate() {
        for proof in [&case.proof[..], &[][..]] {
            let r = run(&m, file, &case.wallet, &case.board.givens, proof);
            assert_eq!(code(&r), Err(INVALID_VERIFYING_KEY), "file {i}");
        }
    }
    // Right length, another content: the transcript changes.
    let mut other = body.to_vec();
    other[400] ^= 1;
    assert_eq!(
        code(&run(
            &m,
            &other,
            &case.wallet,
            &case.board.givens,
            &case.proof
        )),
        Err(INVALID_PROOF)
    );
}
