//! What Plonky3's verifier costs on Solana, for several parameters. Build first.
use mollusk_svm::{result::ProgramResult, Mollusk};
use p3_uni_stark::prove;
use solana_account::Account;
use solana_address::Address;
use solana_instruction::{AccountMeta, Instruction};
use solana_program_error::ProgramError;
use stark_4x4::config::{config, Params};
use stark_4x4::{public_inputs, trace, SudokuAir, GIVENS, SOLUTION};
use stark_4x4_onchain::REFUSED;

const PROGRAM: Address = Address::new_from_array([9; 32]);

fn account(data: Vec<u8>) -> Account {
    Account {
        lamports: 1_000_000_000,
        data,
        owner: PROGRAM,
        executable: false,
        rent_epoch: u64::MAX,
    }
}

fn run(p: Params, proof: &[u8], wallet: [u8; 32]) -> (u64, ProgramResult) {
    let mut mollusk = Mollusk::new(
        &PROGRAM,
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../target/deploy/stark_4x4_onchain"
        ),
    );
    mollusk.compute_budget.compute_unit_limit = 1_000_000_000;
    mollusk.compute_budget.heap_size = 256 * 1024;
    let (wallet, buffer) = (
        Address::new_from_array(wallet),
        Address::new_from_array([3; 32]),
    );
    let head = [
        p.log_rows,
        p.log_blowup,
        p.queries,
        p.query_pow,
        p.log_arity,
        p.log_final,
    ];
    let instruction = Instruction {
        program_id: PROGRAM,
        accounts: vec![
            AccountMeta::new_readonly(wallet, false),
            AccountMeta::new_readonly(buffer, false),
        ],
        data: head.iter().map(|n| *n as u8).chain(GIVENS).collect(),
    };
    let result = mollusk.process_instruction(
        &instruction,
        &[(wallet, account(vec![])), (buffer, account(proof.to_vec()))],
    );
    (result.compute_units_consumed, result.program_result)
}

#[test]
fn cost() {
    for (log_rows, log_blowup, queries, log_arity) in
        [(6, 6, 22, 3), (6, 5, 26, 3), (6, 6, 15, 3), (5, 6, 11, 3)]
    {
        let p = Params {
            log_rows,
            log_blowup,
            queries,
            query_pow: 16,
            log_arity,
            log_final: 0,
        };
        let wallet = [0xfe; 32];
        let proof = prove(
            &config(p, [7; 32]),
            &SudokuAir,
            trace(&SOLUTION, log_rows),
            &public_inputs(&wallet, &GIVENS),
        )
        .unwrap_or_else(|e| panic!("{e:?}"));
        let bytes = postcard::to_allocvec(&proof).unwrap();
        let (units, result) = run(p, &bytes, wallet);
        let (masks, fri) = &proof.opening_proof;
        let widths: Vec<usize> = fri
            .input_openings
            .iter()
            .map(|b| b.opened_values[0].iter().map(Vec::len).sum())
            .collect();
        let digests = fri
            .input_openings
            .iter()
            .map(|b| b.opening_proof.1.sibling_hashes.len())
            .sum::<usize>()
            + fri
                .commit_phase_openings
                .iter()
                .map(|b| b.opening_proof.1.sibling_hashes.len())
                .sum::<usize>();
        println!(
            "columns per tree {widths:?}, matrices {:?}, folding rounds {}, sibling digests {digests}",
            masks.iter().map(Vec::len).collect::<Vec<_>>(),
            fri.commit_phase_commits.len(),
        );
        println!("{p:?}: {} bytes, {units} units, {result:?}", bytes.len());
        assert_eq!(result, ProgramResult::Success);
        let (_, other) = run(p, &bytes, [8; 32]);
        assert_eq!(other, ProgramResult::Failure(ProgramError::Custom(REFUSED)));
    }
}

/// Printed by the runtime's log: `RUST_LOG=solana_runtime::message_processor=debug`.
#[test]
fn operations() {
    let mollusk = Mollusk::new(
        &PROGRAM,
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../target/deploy/stark_4x4_onchain"
        ),
    );
    let instruction = Instruction {
        program_id: PROGRAM,
        accounts: vec![],
        data: vec![stark_4x4_onchain::OPERATIONS],
    };
    assert_eq!(
        mollusk
            .process_instruction(&instruction, &[])
            .program_result,
        ProgramResult::Success
    );
}

/// Within a transaction's own limits: 1.4 million units and the default heap of 32 KiB.
#[test]
fn cost_of_the_verifier_for_this_statement() {
    let p = stark_4x4::flat::PARAMS;
    let (mut lowest, mut highest) = (u64::MAX, 0);
    for seed in 0..20 {
        let wallet = [seed ^ 0xa5; 32];
        let proof = prove(
            &config(p, [seed; 32]),
            &SudokuAir,
            trace(&SOLUTION, p.log_rows),
            &public_inputs(&wallet, &GIVENS),
        )
        .unwrap_or_else(|e| panic!("{e:?}"));
        let bytes: Vec<u8> = stark_4x4::flat::flat(&proof)
            .iter()
            .flat_map(|w| w.to_le_bytes())
            .collect();
        let run = |wallet: [u8; 32], proof: &[u8]| {
            let mollusk = Mollusk::new(
                &PROGRAM,
                concat!(
                    env!("CARGO_MANIFEST_DIR"),
                    "/../target/deploy/stark_4x4_onchain"
                ),
            );
            let (wallet, buffer) = (
                Address::new_from_array(wallet),
                Address::new_from_array([3; 32]),
            );
            let instruction = Instruction {
                program_id: PROGRAM,
                accounts: vec![
                    AccountMeta::new_readonly(wallet, false),
                    AccountMeta::new_readonly(buffer, false),
                ],
                data: [&[stark_4x4_onchain::OWN][..], &GIVENS].concat(),
            };
            let accounts = [(wallet, account(vec![])), (buffer, account(proof.to_vec()))];
            mollusk.process_instruction(&instruction, &accounts)
        };
        let result = run(wallet, &bytes);
        assert_eq!(result.program_result, ProgramResult::Success, "seed {seed}");
        lowest = lowest.min(result.compute_units_consumed);
        highest = highest.max(result.compute_units_consumed);
        if seed == 0 {
            println!("{} bytes", bytes.len());
            assert!(run([1; 32], &bytes).program_result.is_err());
            let mut damaged = bytes.clone();
            *damaged.last_mut().unwrap() ^= 1;
            assert!(run(wallet, &damaged).program_result.is_err());
        }
    }
    println!("own verifier: {lowest} to {highest} units over 20 proofs");
}
