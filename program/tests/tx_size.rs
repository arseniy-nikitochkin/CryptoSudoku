//! Serialized size of the largest transactions (spec 5.8): every transaction
//! must fit the 1,232-byte limit. The sizes are those of legacy transactions
//! with the compute-budget instruction pair the SDK adds. Run with
//! `cargo test -p sudoku-bounty --test tx_size -- --nocapture` to print them.

mod common;

use common::token::*;
use common::*;
use solana_address::Address;
use solana_instruction::Instruction;
use solana_message::Message;

const LIMIT: usize = 1_232;

fn compute_budget_program() -> Address {
    use std::str::FromStr;
    Address::from_str("ComputeBudget111111111111111111111111111111").unwrap()
}

/// SetComputeUnitLimit and SetComputeUnitPrice, as the SDK sets them.
fn budget() -> [Instruction; 2] {
    let mut limit = vec![2u8];
    limit.extend_from_slice(&200_000u32.to_le_bytes());
    let mut price = vec![3u8];
    price.extend_from_slice(&1_000u64.to_le_bytes());
    [
        Instruction {
            program_id: compute_budget_program(),
            accounts: vec![],
            data: limit,
        },
        Instruction {
            program_id: compute_budget_program(),
            accounts: vec![],
            data: price,
        },
    ]
}

fn shortvec_len(n: usize) -> usize {
    if n < 0x80 {
        1
    } else if n < 0x4000 {
        2
    } else {
        3
    }
}

/// Wire size of a legacy transaction: signature count, signatures, message.
fn size_of(ixs: &[Instruction], payer: &Address) -> (usize, usize) {
    let message = Message::new(ixs, Some(payer));
    let sigs = usize::from(message.header.num_required_signatures);
    let size = shortvec_len(sigs) + 64 * sigs + message.serialize().len();
    (size, message.account_keys.len())
}

fn report(name: &str, ixs: &[Instruction], payer: &Address) -> usize {
    let (size, keys) = size_of(ixs, payer);
    eprintln!(
        "TXSIZE | {name} | {size} | {keys} | {}",
        LIMIT - size.min(LIMIT)
    );
    assert!(size <= LIMIT, "{name}: {size} bytes exceeds {LIMIT}");
    size
}

fn with_budget(ixs: Vec<Instruction>) -> Vec<Instruction> {
    let mut all = budget().to_vec();
    all.extend(ixs);
    all
}

fn create_token_tx(kind: MintKind) -> usize {
    let fx = TokFx::new(kind);
    let args = CreateArgs {
        box_side: 4,
        cells: givens(4),
        ..fx.create_args(32)
    };
    let source = ata(&fx.creator, &fx.token_program, &fx.mint);
    let ix = create_token_ix(
        &fx.creator,
        &fx.bounty.address(),
        &fx.mint,
        &source,
        &fx.vault,
        &fx.token_program,
        &args,
    );
    report(
        &format!("create_bounty_token 16x16, {kind:?}"),
        &with_budget(vec![ix]),
        &fx.creator,
    )
}

fn reveal_claim_tx(kind: MintKind, separate_fee_payer: bool) -> usize {
    let mut fx = TokFx::new(kind);
    fx.bounty = fx.bounty.clone().with_box(4);
    fx.solution = solution(4);
    let sub = fx.committed(0);
    let dest = ata(&fx.solver, &fx.token_program, &fx.mint);
    let ixs = with_budget(vec![
        ata_create_ix(&fx.solver, &fx.solver, &fx.mint, &fx.token_program),
        reveal_ix(
            &fx.solver,
            &fx.bounty.address(),
            &sub.address(),
            &fx.solution,
        ),
        claim_token_ix(
            &fx.solver,
            true,
            &fx.bounty.address(),
            &sub.address(),
            &fx.mint,
            &fx.vault,
            &dest,
            &fx.token_program,
        ),
    ]);
    let payer = if separate_fee_payer {
        unique()
    } else {
        fx.solver
    };
    let label = if separate_fee_payer {
        ", separate fee payer"
    } else {
        ""
    };
    report(
        &format!("reveal + claim_token + create ATA 16x16, {kind:?}{label}"),
        &ixs,
        &payer,
    )
}

#[test]
fn the_largest_token_transactions_fit_in_1232_bytes() {
    for kind in ACCEPTED {
        create_token_tx(kind);
        reveal_claim_tx(kind, false);
        reveal_claim_tx(kind, true);
    }
}

#[test]
fn the_largest_sol_transactions_fit_in_1232_bytes() {
    let creator = unique();
    let args = CreateArgs {
        box_side: 4,
        cells: givens(4),
        max_winners: 32,
        ..CreateArgs::new(1)
    };
    let bounty = bounty_pda(&creator, 1).0;
    report(
        "create_bounty_sol 16x16",
        &with_budget(vec![create_ix(&creator, &bounty, &args)]),
        &creator,
    );
    let solver = unique();
    let sol = solution(4);
    let sub = submission_pda(&bounty, &solver).0;
    report(
        "reveal + claim_sol 16x16",
        &with_budget(vec![
            reveal_ix(&solver, &bounty, &sub, &sol),
            claim_ix(&solver, &bounty, &sub),
        ]),
        &solver,
    );
}

#[test]
fn the_size_helper_matches_a_real_transaction() {
    // Cross-check of the wire size: a signed transaction through LiteSVM's
    // serializer would be rejected above the limit, so check the arithmetic
    // against a transaction of known size: one signature, one account, one
    // instruction with 10 data bytes.
    let payer = unique();
    let ix = Instruction {
        program_id: system_program(),
        accounts: vec![solana_instruction::AccountMeta::new(payer, true)],
        data: vec![0; 10],
    };
    // 1 (sig count) + 64 + header 3 + keys (1 + 2*32) + blockhash 32
    // + instructions (1 + program idx 1 + accounts (1+1) + data (1+10)).
    let expected = 1 + 64 + 3 + (1 + 64) + 32 + (1 + 1 + 2 + 11);
    assert_eq!(size_of(&[ix], &payer).0, expected);
}

// ---------------------------------------------------------------------------
// Proof mode (spec 15.10): the proof is 192 bytes, and a winner may need an
// associated token account in the same transaction
// ---------------------------------------------------------------------------

fn submit_token_tx(kind: MintKind, separate_fee_payer: bool) -> usize {
    use common::proof::*;
    let fx = ProofTokFx::new(kind, 32);
    let t = &fx.tok;
    let dest = ata(&t.solver, &t.token_program, &t.mint);
    let ixs = with_budget(vec![
        ata_create_ix(&t.solver, &t.solver, &t.mint, &t.token_program),
        submit_token_ix(
            &t.solver,
            &t.bounty.address(),
            &fx.record_address(),
            &t.mint,
            &t.vault,
            &dest,
            &t.token_program,
            &fx.proof(),
        ),
    ]);
    let payer = if separate_fee_payer {
        unique()
    } else {
        t.solver
    };
    let label = if separate_fee_payer {
        ", separate fee payer"
    } else {
        ""
    };
    report(
        &format!("submit_proof_token + create ATA, {kind:?}{label}"),
        &ixs,
        &payer,
    )
}

#[test]
fn the_largest_proof_transactions_fit_in_1232_bytes() {
    use common::proof::*;
    for kind in ACCEPTED {
        submit_token_tx(kind, false);
        submit_token_tx(kind, true);
    }
    let fx = ProofFx::new(32);
    let ix = submit_sol_ix(
        &fx.solver,
        &fx.bounty.address(),
        &fx.record_address(),
        &fx.proof(),
    );
    report("submit_proof_sol", &with_budget(vec![ix]), &fx.solver);
    let ix = close_record_ix(&fx.solver, &fx.record_address(), &fx.bounty.address());
    report("close_winner_record", &with_budget(vec![ix]), &fx.solver);
}

#[test]
fn creating_a_16x16_proof_bounty_fits_in_1232_bytes() {
    use common::proof::*;
    // Mode and scheme are in the arguments of every creation, so the size is
    // that of phase 1; measured again with the proof-mode arguments.
    let creator = unique();
    let args = CreateArgs {
        box_side: 4,
        cells: givens(4),
        max_winners: 32,
        ..CreateArgs::proof(1)
    };
    let bounty = bounty_pda(&creator, 1).0;
    report(
        "create_bounty_sol 16x16, mode 1",
        &with_budget(vec![create_ix(&creator, &bounty, &args)]),
        &creator,
    );
    for kind in ACCEPTED {
        let fx = TokFx::new(kind);
        let args = CreateArgs {
            box_side: 4,
            cells: givens(4),
            mode: 1,
            scheme: SCHEME,
            commit_deadline: 0,
            ..fx.create_args(32)
        };
        let source = ata(&fx.creator, &fx.token_program, &fx.mint);
        let ix = create_token_ix(
            &fx.creator,
            &fx.bounty.address(),
            &fx.mint,
            &source,
            &fx.vault,
            &fx.token_program,
            &args,
        );
        report(
            &format!("create_bounty_token 16x16, mode 1, {kind:?}"),
            &with_budget(vec![ix]),
            &fx.creator,
        );
    }
}

// ---------------------------------------------------------------------------
// The PLONK scheme (spec 15.16): the proof is 624 bytes, 432 more than a Groth16
// proof of 192, and the largest transaction leaves 11 bytes with a separate fee
// payer
// ---------------------------------------------------------------------------

fn plonk_submit_token_tx(kind: MintKind, separate_fee_payer: bool) -> usize {
    use common::proof::*;
    let fx = ProofTokFx::new(kind, 32);
    let t = &fx.tok;
    let dest = ata(&t.solver, &t.token_program, &t.mint);
    let ixs = with_budget(vec![
        ata_create_ix(&t.solver, &t.solver, &t.mint, &t.token_program),
        submit_token_ix(
            &t.solver,
            &t.bounty.address(),
            &fx.record_address(),
            &t.mint,
            &t.vault,
            &dest,
            &t.token_program,
            &[7u8; 624],
        ),
    ]);
    let payer = if separate_fee_payer {
        unique()
    } else {
        t.solver
    };
    let label = if separate_fee_payer {
        ", separate fee payer"
    } else {
        ""
    };
    report(
        &format!("submit_proof_token + create ATA, PLONK, {kind:?}{label}"),
        &ixs,
        &payer,
    )
}

#[test]
fn the_largest_plonk_transactions_are_the_sizes_of_the_spec_and_fit_in_1232_bytes() {
    use common::proof::*;
    for kind in ACCEPTED {
        let own = plonk_submit_token_tx(kind, false);
        let separate = plonk_submit_token_tx(kind, true);
        // Spec 15.16 and 5.8: 1,125 bytes, and 1,221 with a separate fee payer,
        // which leaves 11 of the 1,232.
        assert_eq!(own, 1_125, "{kind:?}");
        assert_eq!(separate, 1_221, "{kind:?}");
        assert_eq!(LIMIT - separate, 11, "{kind:?}");
        // 432 more than with a Groth16 proof of 192 bytes.
        assert_eq!(own, submit_token_tx(kind, false) + 432, "{kind:?}");
        assert_eq!(separate, submit_token_tx(kind, true) + 432, "{kind:?}");
    }
    let fx = ProofFx::new(32);
    let ix = submit_sol_ix(
        &fx.solver,
        &fx.bounty.address(),
        &fx.record_address(),
        &[7u8; 624],
    );
    let size = report(
        "submit_proof_sol, PLONK",
        &with_budget(vec![ix]),
        &fx.solver,
    );
    assert!(
        size < 1_125,
        "the SOL transaction is smaller than the token one"
    );
}

#[test]
fn a_plonk_proof_twelve_bytes_longer_than_the_spec_allows_no_longer_fits_with_a_separate_payer() {
    // The largest transaction leaves 11 bytes: a proof 12 bytes longer would not
    // fit, which is why the verifier takes exactly 624 and the inverse is not
    // sent (spec 15.16).
    use common::proof::*;
    let fx = ProofTokFx::new(MintKind::Spl, 32);
    let t = &fx.tok;
    let dest = ata(&t.solver, &t.token_program, &t.mint);
    let build = |len: usize| {
        let ixs = with_budget(vec![
            ata_create_ix(&t.solver, &t.solver, &t.mint, &t.token_program),
            submit_token_ix(
                &t.solver,
                &t.bounty.address(),
                &fx.record_address(),
                &t.mint,
                &t.vault,
                &dest,
                &t.token_program,
                &vec![7u8; len],
            ),
        ]);
        size_of(&ixs, &unique()).0
    };
    assert_eq!(LIMIT - build(624), 11);
    assert!(build(635) <= LIMIT);
    assert!(build(636) > LIMIT, "12 bytes more no longer fit");
}

// ---------------------------------------------------------------------------
// The proof upload (spec 15.17): the largest chunk of one write, the
// transaction that opens the largest upload, and the submit
// ---------------------------------------------------------------------------

#[test]
fn the_largest_upload_write_fits_in_1232_bytes_and_one_byte_more_does_not() {
    use common::upload as up;
    for separate in [false, true] {
        for with_budget_ixs in [false, true] {
            let chunk = up::max_chunk(separate, with_budget_ixs);
            let solver = unique();
            let upload = unique();
            let payer = if separate { unique() } else { solver };
            let build = |len: usize| {
                let mut ixs = vec![];
                if with_budget_ixs {
                    ixs.push(up::compute_limit_ix(200_000));
                    ixs.push(up::compute_price_ix(1_000));
                }
                ixs.push(up::write_ix(&solver, &upload, 0, &vec![7u8; len]));
                ixs
            };
            let (fits, _) = size_of(&build(chunk), &payer);
            let (over, _) = size_of(&build(chunk + 1), &payer);
            eprintln!(
                "TXSIZE | write_proof_upload chunk {chunk}, separate payer {separate}, budget {with_budget_ixs} | {fits} | over by one: {over}"
            );
            assert!(fits <= LIMIT, "the chunk of {chunk} bytes gives {fits}");
            assert!(
                over > LIMIT,
                "a chunk of {} bytes still fits: {over}",
                chunk + 1
            );
            // The two sizes agree with the helper the tests share.
            assert_eq!(fits, up::tx_size(&build(chunk), &payer));
        }
    }
    // A fee payer and the budget pair cost bytes: the chunk shrinks with each.
    assert!(up::max_chunk(true, true) < up::max_chunk(false, true));
    assert!(up::max_chunk(false, true) < up::max_chunk(false, false));
}

#[test]
fn the_upload_opening_and_submit_transactions_fit_in_1232_bytes() {
    use common::proof::*;
    use common::upload as up;
    let fx = ProofFx::new(32);
    let upload = fx.upload_address();
    // Five resizes in one transaction open the largest upload (a proof of 48,660 bytes, an account of 48,728).
    let resizes: Vec<Instruction> = [10_240u32, 20_480, 30_720, 40_960, 48_660]
        .into_iter()
        .map(|n| up::resize_ix(&fx.solver, &fx.bounty.address(), &upload, n))
        .collect();
    report("resize_proof_upload x5", &with_budget(resizes), &fx.solver);
    report(
        "resize_proof_upload x5, separate fee payer",
        &with_budget(
            [10_240u32, 20_480, 30_720, 40_960, 48_660]
                .into_iter()
                .map(|n| up::resize_ix(&fx.solver, &fx.bounty.address(), &upload, n))
                .collect(),
        ),
        &unique(),
    );
    report(
        "close_proof_upload",
        &with_budget(vec![up::close_upload_ix(&fx.solver, &upload)]),
        &fx.solver,
    );
    report(
        "submit_uploaded_proof_sol",
        &with_budget(vec![up::submit_uploaded_sol_ix(
            &fx.solver,
            &fx.bounty.address(),
            &fx.record_address(),
            &upload,
        )]),
        &fx.solver,
    );
    for kind in ACCEPTED {
        let t = ProofTokFx::new(kind, 32);
        let tok = &t.tok;
        let dest = ata(&tok.solver, &tok.token_program, &tok.mint);
        let ixs = with_budget(vec![
            ata_create_ix(&tok.solver, &tok.solver, &tok.mint, &tok.token_program),
            up::submit_uploaded_token_ix(
                &tok.solver,
                &tok.bounty.address(),
                &t.record_address(),
                &t.upload_address(),
                &tok.mint,
                &tok.vault,
                &dest,
                &tok.token_program,
            ),
        ]);
        report(
            &format!("submit_uploaded_proof_token + create ATA, {kind:?}"),
            &ixs,
            &tok.solver,
        );
        report(
            &format!("submit_uploaded_proof_token + create ATA, {kind:?}, separate fee payer"),
            &ixs,
            &unique(),
        );
    }
}
