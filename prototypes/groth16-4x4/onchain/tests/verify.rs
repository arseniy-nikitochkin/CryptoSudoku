//! The built program under Mollusk and LiteSVM: what it accepts, what it refuses
//! and what it costs. Build first (`prototypes/groth16-4x4/README.md`).

use std::{sync::LazyLock, time::Instant};

use ark_bls12_381::{Bls12_381, Fq, Fq2, G1Affine, G2Affine};
use ark_ec::AffineRepr;
use ark_ff::UniformRand;
use ark_groth16::ProvingKey;
use ark_serialize::CanonicalSerialize;
use ark_std::rand::{rngs::StdRng, SeedableRng};
use groth16_4x4::{groth16, SudokuCircuit};
use groth16_4x4_onchain::{INVALID_KEY, INVALID_POINT, INVALID_PROOF};
use litesvm::LiteSVM;
use mollusk_svm::{program::keyed_account_for_system_program, result::ProgramResult, Mollusk};
use solana_account::Account;
use solana_address::Address;
use solana_instruction::{AccountMeta, Instruction};
use solana_keypair::Keypair;
use solana_message::Message;
use solana_signer::Signer;
use solana_transaction::Transaction;

const PROGRAM: Address = Address::new_from_array([9; 32]);
const PROGRAM_FILE: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../target/deploy/groth16_4x4_onchain"
);
const WALLET: [u8; 32] = [0xfe; 32];
#[rustfmt::skip]
const SOLUTION: [u8; 16] = [
    1, 2, 3, 4,
    3, 4, 1, 2,
    2, 1, 4, 3,
    4, 3, 2, 1,
];
const GIVENS: [u8; 16] = [1, 0, 0, 4, 0, 0, 1, 0, 0, 1, 0, 0, 4, 0, 0, 1];

/// Test randomness, fixed so that a failure repeats.
fn rng(seed: u8) -> StdRng {
    StdRng::from_seed([seed; 32])
}

static KEY: LazyLock<ProvingKey<Bls12_381>> =
    LazyLock::new(|| groth16::insecure_setup(&mut rng(1)));

fn prove(wallet: [u8; 32], givens: [u8; 16]) -> [u8; groth16::PROOF_LEN] {
    let circuit = SudokuCircuit {
        givens,
        wallet,
        solution: SOLUTION,
    };
    groth16::proof_bytes(&groth16::prove(&KEY, circuit, &mut rng(2)).unwrap())
}

fn instruction(wallet: [u8; 32], givens: [u8; 16], proof: &[u8]) -> Instruction {
    Instruction {
        program_id: PROGRAM,
        accounts: vec![
            AccountMeta::new_readonly(wallet.into(), true),
            AccountMeta::new_readonly(key_address(), false),
        ],
        data: [proof, &givens].concat(),
    }
}

fn key_address() -> Address {
    Address::new_from_array([3; 32])
}

fn key_account(data: Vec<u8>) -> Account {
    Account {
        lamports: 1_000_000_000,
        data,
        owner: PROGRAM,
        executable: false,
        rent_epoch: u64::MAX,
    }
}

/// Runs the program and returns its result and the compute units it used.
fn run_with_key(
    key: Vec<u8>,
    wallet: [u8; 32],
    givens: [u8; 16],
    proof: &[u8],
) -> (ProgramResult, u64) {
    let mollusk = Mollusk::new(&PROGRAM, PROGRAM_FILE);
    let result = mollusk.process_instruction(
        &instruction(wallet, givens, proof),
        &[
            (
                wallet.into(),
                Account::new(1_000_000_000, 0, &keyed_account_for_system_program().0),
            ),
            (key_address(), key_account(key)),
        ],
    );
    (result.program_result, result.compute_units_consumed)
}

fn run(wallet: [u8; 32], givens: [u8; 16], proof: &[u8]) -> ProgramResult {
    run_with_key(groth16::verifying_key_bytes(&KEY.vk), wallet, givens, proof).0
}

fn custom(code: u32) -> ProgramResult {
    ProgramResult::Failure(solana_instruction_error(code))
}

fn solana_instruction_error(code: u32) -> pinocchio::error::ProgramError {
    pinocchio::error::ProgramError::Custom(code)
}

fn compressed(point: impl CanonicalSerialize) -> Vec<u8> {
    let mut bytes = Vec::new();
    point.serialize_compressed(&mut bytes).unwrap();
    bytes
}

/// The proof with A, B or C replaced.
fn with_part(proof: &[u8], part: usize, bytes: &[u8]) -> Vec<u8> {
    let start = [0, 48, 144][part];
    let mut proof = proof.to_vec();
    proof[start..start + bytes.len()].copy_from_slice(bytes);
    proof
}

#[test]
fn a_valid_proof_is_accepted() {
    assert_eq!(
        run(WALLET, GIVENS, &prove(WALLET, GIVENS)),
        ProgramResult::Success
    );
}

#[test]
fn a_proof_with_another_point_is_refused() {
    let proof = prove(WALLET, GIVENS);
    let g1 = compressed(G1Affine::generator());
    let g2 = compressed(G2Affine::generator());
    for (part, bytes) in [(0, &g1), (1, &g2), (2, &g1)] {
        let altered = with_part(&proof, part, bytes);
        assert_eq!(
            run(WALLET, GIVENS, &altered),
            custom(INVALID_PROOF),
            "part {part}"
        );
    }
}

#[test]
fn a_proof_sent_by_another_wallet_is_refused() {
    let proof = prove(WALLET, GIVENS);
    // The wallet's two public inputs are bytes 0 to 30 and byte 31.
    for byte in [0, 30, 31] {
        let mut wallet = WALLET;
        wallet[byte] ^= 1;
        assert_eq!(
            run(wallet, GIVENS, &proof),
            custom(INVALID_PROOF),
            "byte {byte}"
        );
    }
}

#[test]
fn a_proof_for_other_givens_is_refused() {
    let proof = prove(WALLET, GIVENS);
    for cell in 0..16 {
        let mut givens = GIVENS;
        givens[cell] = if givens[cell] == 0 { SOLUTION[cell] } else { 0 };
        assert_eq!(
            run(WALLET, givens, &proof),
            custom(INVALID_PROOF),
            "cell {cell}"
        );
    }
}

#[test]
fn a_bad_point_is_refused() {
    let proof = prove(WALLET, GIVENS);
    let mut rng = rng(3);
    // A coordinate with no point, and a point outside the subgroup.
    let g1_x = |on_curve| loop {
        let x = Fq::rand(&mut rng);
        match G1Affine::get_point_from_x_unchecked(x, false) {
            Some(point) if on_curve && !point.is_in_correct_subgroup_assuming_on_curve() => {
                break compressed(point)
            }
            None if !on_curve => {
                let mut bytes = compressed(G1Affine::generator());
                let mut x_bytes = Vec::new();
                x.serialize_uncompressed(&mut x_bytes).unwrap();
                x_bytes.reverse();
                bytes.copy_from_slice(&x_bytes);
                bytes[0] |= 0x80;
                break bytes;
            }
            _ => {}
        }
    };
    let mut g1_x = g1_x;
    let (off_g1, outside_g1) = (g1_x(false), g1_x(true));
    let mut rng = StdRng::from_seed([4; 32]);
    let outside_g2 = loop {
        let x = Fq2::rand(&mut rng);
        if let Some(point) = G2Affine::get_point_from_x_unchecked(x, false) {
            if !point.is_in_correct_subgroup_assuming_on_curve() {
                break compressed(point);
            }
        }
    };
    let infinity_g1 = compressed(G1Affine::zero());
    let infinity_g2 = compressed(G2Affine::zero());
    // All bits of the coordinate set: above the field's prime.
    let mut above_g1 = vec![0xff; 48];
    above_g1[0] = 0x9f;
    let mut above_g2 = vec![0xff; 96];
    above_g2[0] = 0x9f;
    let cases = [
        (0, &off_g1),
        (0, &outside_g1),
        (0, &infinity_g1),
        (0, &above_g1),
        (1, &outside_g2),
        (1, &infinity_g2),
        (1, &above_g2),
        (2, &off_g1),
        (2, &outside_g1),
        (2, &infinity_g1),
        (2, &above_g1),
    ];
    for (case, (part, bytes)) in cases.into_iter().enumerate() {
        let altered = with_part(&proof, part, bytes);
        assert_eq!(
            run(WALLET, GIVENS, &altered),
            custom(INVALID_POINT),
            "case {case}"
        );
    }
}

#[test]
fn a_key_of_another_size_is_refused() {
    let proof = prove(WALLET, GIVENS);
    let key = groth16::verifying_key_bytes(&KEY.vk);
    let short = key[..key.len() - 96].to_vec();
    let long = [&key[..], &key[key.len() - 96..]].concat();
    for key in [short, long, Vec::new()] {
        assert_eq!(
            run_with_key(key, WALLET, GIVENS, &proof).0,
            custom(INVALID_KEY)
        );
    }
}

/// A signed transaction on LiteSVM with its default features, which are
/// mainnet's.
#[test]
fn a_transaction_is_accepted_by_litesvm() {
    let payer = Keypair::new();
    let wallet = payer.pubkey().to_bytes();
    let mut svm = LiteSVM::new();
    svm.airdrop(&payer.pubkey(), 1_000_000_000).unwrap();
    svm.add_program_from_file(PROGRAM, format!("{PROGRAM_FILE}.so"))
        .unwrap();
    svm.set_account(
        key_address(),
        key_account(groth16::verifying_key_bytes(&KEY.vk)),
    )
    .unwrap();

    let proof = prove(wallet, GIVENS);
    let message = Message::new(
        &[instruction(wallet, GIVENS, &proof)],
        Some(&payer.pubkey()),
    );
    let transaction = Transaction::new(&[&payer], message, svm.latest_blockhash());
    // One signature: its count, its 64 bytes, then the message.
    println!(
        "transaction: {} bytes",
        1 + 64 + transaction.message.serialize().len()
    );
    let meta = svm.send_transaction(transaction).unwrap();
    println!("litesvm compute units: {}", meta.compute_units_consumed);
}

#[test]
fn measurements() {
    let key = groth16::verifying_key_bytes(&KEY.vk);
    let start = Instant::now();
    let proof = prove(WALLET, GIVENS);
    let proving = start.elapsed();
    let (result, units) = run_with_key(key.clone(), WALLET, GIVENS, &proof);
    assert_eq!(result, ProgramResult::Success);
    let mut proving_key = Vec::new();
    KEY.serialize_uncompressed(&mut proving_key).unwrap();
    println!("mollusk compute units: {units}");
    println!(
        "proof: {} bytes, verifying key: {} bytes",
        proof.len(),
        key.len()
    );
    println!(
        "proving key: {} bytes uncompressed, {} compressed",
        proving_key.len(),
        KEY.compressed_size()
    );
    println!("native proving: {proving:?}");
}

/// Run by `web/measure.mjs`, which makes the proof in a browser.
#[test]
#[ignore = "needs a proof made by web/measure.mjs"]
fn a_browser_proof_is_accepted() {
    let path = std::env::var("BROWSER_PROOF").expect("the path of the proof");
    let proof = std::fs::read(path).unwrap();
    assert_eq!(run(WALLET, GIVENS, &proof), ProgramResult::Success);
}
