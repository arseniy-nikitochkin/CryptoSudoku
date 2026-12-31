//! `solve` in proof mode, paid: whole lifecycles with the real prover and the real token programs
//! (spec 7.5 "solve", 15.10 "Lifecycle", 15.13 "Flows").

use sudoku_bounty_sdk::*;

use crate::check::*;
use crate::per_asset;
use crate::scene::*;
use crate::support::*;
use crate::world::*;

// ---------------------------------------------------------------------------------------------
// One win
// ---------------------------------------------------------------------------------------------

fn a_win_pays_one_prize_and_writes_one_record(asset: Asset) {
    let s = Scene::devnet(asset);
    let created = s.create_proof(2, 1);
    let bounty = created.bounty;
    let (a, probe) = s.real_solver("a");
    let before =
        s.w.snapshot(&s.track_proof(&bounty, &[&a.address(), &s.creator.address]));
    let capture = Capture::default();
    let solved = a
        .client
        .solve_with(Solve::new(bounty, &solution(2)), &capture.options())
        .unwrap();
    let sig = solved_signature(&solved);
    let SolveResult::Proved(proved) = solved else {
        panic!("a proof-mode bounty is proved, got {solved:?}");
    };
    assert_eq!(proved.outcome, ProofOutcome::Won);
    assert_eq!(proved.prize, asset.prize());
    assert_eq!(proved.scheme, SCHEME);
    assert_eq!(proved.proof_len, 192, "a Groth16 proof of spec 15.11");
    assert!(proved.proving_time > std::time::Duration::ZERO);
    assert_eq!(proved.winner_record, winner_pda(&bounty, &a.address()).0);
    let landed = proved.transaction.as_ref().expect("this call landed it");
    let fee = s.fee(landed);
    s.w.assert_changes(
        "a win",
        &before,
        &s.win_deltas(&bounty, &a.address(), fee, &before),
    );
    assert_eq!(probe.calls(), 1);

    // The record, byte by byte (spec 15.10).
    let data = s.record(&bounty, &a.address()).expect("a winner record");
    assert_eq!(data.len(), 75);
    assert_eq!((data[0], data[1]), (3, 1), "discriminator and version");
    assert_eq!(data[2], winner_pda(&bounty, &a.address()).1, "bump");
    assert_eq!(&data[3..35], bounty.as_ref());
    assert_eq!(&data[35..67], a.address().as_ref());
    assert_eq!(
        u64::from_le_bytes(data[67..75].try_into().unwrap()),
        s.w.bounty_view(&bounty).created_slot
    );
    // The Bounty: one winner, one prize paid, nothing else touched.
    let view = s.w.bounty_view(&bounty);
    assert_eq!(
        (view.winners_len, view.claimed, view.commit_count),
        (1, 1, 0)
    );
    assert_eq!(view.winners, vec![0], "`winners` stays zero in proof mode");
    assert_eq!((view.mode, view.scheme, view.refunded), (1, SCHEME, 0));

    // The reports: proving, proved, one transaction signed, the end.
    let reports = capture.reports();
    let at = |f: &dyn Fn(&Progress) -> bool| reports.iter().position(f).expect("a report");
    let started = at(&|p| {
        matches!(
            p,
            Progress::ProvingStarted {
                scheme: 1,
                box_side: 2
            }
        )
    });
    let done = at(&|p| {
        matches!(
            p,
            Progress::Proved {
                scheme: 1,
                box_side: 2,
                proof_len: 192,
                ..
            }
        )
    });
    let signed = at(&|p| matches!(p, Progress::Signed { .. }));
    assert!(started < done && done < signed, "{reports:?}");
    assert_eq!(capture.labels(), vec![TransactionLabel::SubmitProof]);
    assert!(matches!(
        capture.ended().last(),
        Some((Action::Solve, Outcome::Landed))
    ));
    assert_eq!(sig, Some(landed.signature));
}
per_asset!(
    win_pays_one_prize_and_writes_one_record,
    a_win_pays_one_prize_and_writes_one_record
);

fn solved_signature(result: &SolveResult) -> Option<solana_signature::Signature> {
    result.transaction().map(|t| t.signature)
}

// ---------------------------------------------------------------------------------------------
// N winners, and the close at once; the winner records come back
// ---------------------------------------------------------------------------------------------

fn n_winners_close_at_once_and_recover_their_records(asset: Asset) {
    let s = Scene::devnet(asset);
    let created = s.create_proof(2, 1);
    let bounty = created.bounty;
    let (a, _) = s.real_solver("a");
    let (b, _) = s.real_solver("b");
    s.win(&a, &bounty, &solution(2));
    s.win(&b, &bounty, &solution(2));
    let view = s.w.bounty_view(&bounty);
    assert_eq!((view.winners_len, view.claimed), (2, 2));
    // Nothing more can be won: the phase is closed and the creator closes at once.
    let st = s.client.status(&bounty).unwrap();
    assert_eq!(st.phase, BountyPhase::Closed);
    assert!(st.winners_final);
    assert_eq!(st.unpaid_winners, 0);
    assert_eq!(st.refundable, 0);
    assert_eq!(
        st.creator_action,
        CreatorAction::Close {
            refund: 0,
            closes_accounts: true
        }
    );
    let before = s.w.snapshot(&s.track_proof(&bounty, &[&s.creator.address]));
    let closed = s.client.close_bounty(&bounty).unwrap();
    assert!(closed.closed);
    assert_eq!((closed.refunded, closed.unpaid_winners), (0, 0));
    let fee = s.fee(&closed.transaction);
    s.w.assert_changes(
        "the close",
        &before,
        &s.close_deltas(&bounty, &s.creator.address, fee, &before, 0),
    );
    assert!(!s.w.exists(&bounty));
    if asset.is_token() {
        assert!(!s.w.exists(&s.vault(&bounty)));
    }
    // Each winner takes back the rent of its record.
    for who in [&a, &b] {
        let address = who.address();
        let record = winner_pda(&bounty, &address).0;
        let rent = s.w.rent(WINNER_RECORD_LEN);
        let before = s.w.snapshot(&[address, record]);
        let got = who.client.recover_rent(&bounty).unwrap();
        assert_eq!(got.account, RentAccount::WinnerRecord);
        assert_eq!(got.rent_returned, rent);
        let fee = s.fee(&got.transaction);
        s.w.assert_changes(
            "recover_rent",
            &before,
            &[
                (address, sol(i128::from(rent) - fee)),
                (record, sol(-i128::from(rent))),
            ],
        );
        assert!(!s.w.exists(&record));
    }
}
per_asset!(
    n_winners_close_and_recover,
    n_winners_close_at_once_and_recover_their_records
);

fn fewer_than_n_refund_at_the_expiry(asset: Asset) {
    let s = Scene::devnet(asset);
    let created = s.create_proof(3, 1);
    let bounty = created.bounty;
    let (a, _) = s.real_solver("a");
    s.win(&a, &bounty, &solution(2));
    // While a slot is free and the bounty has not expired, nothing can be returned.
    let sent = s.sent();
    wrong_phase(
        s.client.close_bounty(&bounty),
        ProgramError::CloseNotAllowed,
    );
    assert_eq!(s.sent(), sent, "refused before anything is sent");
    s.w.warp_to(EXPIRY);
    let st = s.client.status(&bounty).unwrap();
    assert_eq!(st.phase, BountyPhase::Settlement);
    assert_eq!(st.refundable, 2 * asset.prize());
    assert_eq!(st.unpaid_winners, 0);
    let before = s.w.snapshot(&s.track_proof(&bounty, &[&s.creator.address]));
    let closed = s.client.close_bounty(&bounty).unwrap();
    assert!(
        closed.closed,
        "every winner was paid at once, so one close does both"
    );
    assert_eq!(closed.refunded, 2 * asset.prize());
    let fee = s.fee(&closed.transaction);
    s.w.assert_changes(
        "the close",
        &before,
        &s.close_deltas(&bounty, &s.creator.address, fee, &before, 2 * asset.prize()),
    );
    assert!(!s.w.exists(&bounty));
    let got = a.client.recover_rent(&bounty).unwrap();
    assert_eq!(got.account, RentAccount::WinnerRecord);
}
per_asset!(
    fewer_than_n_refund_at_expiry,
    fewer_than_n_refund_at_the_expiry
);

#[test]
fn a_bounty_made_again_at_the_same_address_can_be_won_by_the_same_wallet_again() {
    let s = Scene::devnet(Asset::Sol);
    let first = s.create_proof(1, 1);
    let (a, _) = s.real_solver("a");
    s.win(&a, &first.bounty, &solution(2));
    s.client.close_bounty(&first.bounty).unwrap();
    // Nobody recovers the record. A later instance at the same address:
    s.w.warp_to(NOW + 100);
    let second = s.create_proof(1, 1);
    assert_eq!(second.bounty, first.bounty, "the same address");
    let leftover = s.record(&second.bounty, &a.address()).unwrap();
    // The record of the first instance does not hold the new one's creation slot.
    assert_ne!(
        u64::from_le_bytes(leftover[67..75].try_into().unwrap()),
        s.w.bounty_view(&second.bounty).created_slot
    );
    let status = s
        .client
        .status_with(
            &second.bounty,
            &StatusOptions {
                solver: Some(a.address()),
                ..StatusOptions::default()
            },
        )
        .unwrap();
    let side = status.solver.unwrap();
    assert_eq!(
        side.outcome,
        SolverOutcome::None,
        "it has not won this instance"
    );
    // The wallet wins the new instance, and the new record replaces the old one.
    let won = s.win(&a, &second.bounty, &solution(2));
    assert_eq!(won.outcome, ProofOutcome::Won);
    let now = s.record(&second.bounty, &a.address()).unwrap();
    assert_eq!(
        u64::from_le_bytes(now[67..75].try_into().unwrap()),
        s.w.bounty_view(&second.bounty).created_slot
    );
}

// ---------------------------------------------------------------------------------------------
// The expiry
// ---------------------------------------------------------------------------------------------

#[test]
fn the_last_second_before_the_expiry_still_wins_and_the_expiry_itself_does_not() {
    let s = Scene::devnet(Asset::Sol);
    let created = s.create_proof(2, 1);
    let (a, _) = s.real_solver("a");
    let (b, probe_b) = s.real_solver("b");
    s.w.warp_to(EXPIRY - 1);
    assert_eq!(
        s.win(&a, &created.bounty, &solution(2)).outcome,
        ProofOutcome::Won
    );
    s.w.warp_to(EXPIRY);
    let sent = s.sent();
    wrong_phase(
        b.client.solve(&created.bounty, &solution(2)),
        ProgramError::BountyExpired,
    );
    assert_eq!(probe_b.calls(), 0);
    assert_eq!(s.sent(), sent);
}

// ---------------------------------------------------------------------------------------------
// The other board sizes, with the real prover
// ---------------------------------------------------------------------------------------------

fn win_on(asset: Asset, box_side: u8) {
    let s = Scene::devnet(asset);
    let created = s
        .client
        .create_bounty(CreateBounty {
            board: puzzle(box_side),
            prize: s.prize(),
            winners: 1,
            schedule: proof_schedule(SCHEME),
            id: Some(9),
        })
        .unwrap();
    let (a, probe) = s.real_solver("a");
    let before =
        s.w.snapshot(&s.track_proof(&created.bounty, &[&a.address()]));
    let won = s.win(&a, &created.bounty, &solution(box_side));
    assert_eq!(won.proof_len, 192);
    let fee = s.fee(won.transaction.as_ref().unwrap());
    s.w.assert_changes(
        "a win",
        &before,
        &s.win_deltas(&created.bounty, &a.address(), fee, &before),
    );
    let seen = probe.seen();
    assert_eq!(seen.len(), 1);
    assert_eq!(seen[0].box_side, box_side);
    assert_eq!(seen[0].givens, givens(box_side));
}

#[test]
fn a_9x9_board_is_won_on_token_2022() {
    win_on(Asset::Token2022, 3);
}

#[test]
fn a_9x9_board_is_won_for_sol_and_spl_token() {
    win_on(Asset::Sol, 3);
    win_on(Asset::Spl, 3);
}

#[test]
fn a_16x16_board_is_won_for_sol() {
    win_on(Asset::Sol, 4);
}

// ---------------------------------------------------------------------------------------------
// The compute limit and the size of the transaction (spec 5.8, 7.5)
// ---------------------------------------------------------------------------------------------

fn limit_and_size(asset: Asset, box_side: u8) {
    let s = Scene::devnet(asset);
    let created = s
        .client
        .create_bounty(CreateBounty {
            board: puzzle(box_side),
            prize: s.prize(),
            winners: 1,
            schedule: proof_schedule(SCHEME),
            id: Some(3),
        })
        .unwrap();
    let (a, _) = s.real_solver("a");
    let count = s.sent();
    s.win(&a, &created.bounty, &solution(box_side));
    let sent = &s.w.recording().sent()[count..];
    assert_eq!(sent.len(), 1, "one transaction");
    let tx = &sent[0];
    let limit = u64::from(tx.info.limit.expect("a compute limit"));
    let used = tx.consumed.expect("measured");
    let what = format!("{} on {box_side}", asset.name());
    assert!(
        limit > used,
        "{what}: limit {limit} must cover the {used} units used"
    );
    assert!(limit <= 1_400_000, "{what}: {limit}");
    assert!(
        limit * 100 <= used * 125,
        "{what}: the limit {limit} is within a quarter above the {used} used"
    );
    assert!(tx.info.size <= 1_232, "{what}: {} bytes", tx.info.size);
}

#[test]
fn the_compute_limit_covers_what_a_proof_uses_and_the_transaction_fits() {
    for asset in [Asset::Sol, Asset::Spl, Asset::Token2022] {
        for box_side in [2u8, 3] {
            limit_and_size(asset, box_side);
        }
    }
    limit_and_size(Asset::Sol, 4);
    limit_and_size(Asset::Token2022Extensions, 4);
}

// ---------------------------------------------------------------------------------------------
// A separate fee payer
// ---------------------------------------------------------------------------------------------

fn a_fee_payer_pays_fees_and_the_new_token_account(asset: Asset) {
    let s = Scene::devnet(asset);
    let created = s.create_proof(1, 1);
    let bounty = created.bounty;
    let wallet = s.w.party("wallet", 10 * SOL);
    let payer = s.w.party("payer", 10 * SOL);
    let client =
        s.w.builder()
            .wallet(wallet.signer())
            .fee_payer(payer.signer())
            .prover(Probe::real())
            .build()
            .unwrap();
    let mut tracked = s.track_proof(&bounty, &[&wallet.address]);
    tracked.push(payer.address);
    let before = s.w.snapshot(&tracked);
    let SolveResult::Proved(won) = client.solve(&bounty, &solution(2)).unwrap() else {
        panic!("proved");
    };
    let fee = s.fee(won.transaction.as_ref().unwrap());
    let rent_r = i128::from(s.w.rent(WINNER_RECORD_LEN));
    let mut expected = s.pay(&bounty, &wallet.address, asset.prize());
    expected.push((wallet.address, sol(-rent_r)));
    expected.push((winner_pda(&bounty, &wallet.address).0, sol(rent_r)));
    expected.push((payer.address, sol(-fee)));
    if asset.is_token() {
        let account = s.ata_of(&wallet.address);
        let rent = i128::from(s.new_account_rent(&before, &account));
        expected.push((payer.address, sol(-rent)));
        expected.push((account, sol(rent)));
    }
    s.w.assert_changes("a win with a fee payer", &before, &expected);
}
per_asset!(
    fee_payer_pays_fees_and_token_account,
    a_fee_payer_pays_fees_and_the_new_token_account
);

// ---------------------------------------------------------------------------------------------
// The token account of the solver
// ---------------------------------------------------------------------------------------------

fn an_existing_token_account_is_used_and_not_recreated(asset: Asset) {
    let s = Scene::devnet(asset);
    let created = s.create_proof(1, 1);
    let (a, _) = s.real_solver("a");
    let program = s.program().unwrap();
    let account = s.w.fund_ata(&program, &s.mint.unwrap(), &a.address(), 5);
    let before =
        s.w.snapshot(&[account, a.address(), s.vault(&created.bounty)]);
    s.win(&a, &created.bounty, &solution(2));
    assert_eq!(s.w.token_balance(&account), 5 + asset.prize());
    let after = s.w.snapshot(&[account]);
    assert_eq!(
        after.balances[&account].0, before.balances[&account].0,
        "the existing account keeps its rent: none was paid again"
    );
}

#[test]
fn an_existing_token_account_is_used() {
    for asset in [Asset::Spl, Asset::Token2022, Asset::Token2022Extensions] {
        an_existing_token_account_is_used_and_not_recreated(asset);
    }
}

// ---------------------------------------------------------------------------------------------
// The instruction form
// ---------------------------------------------------------------------------------------------

#[test]
fn the_instruction_form_proves_and_builds_the_submit_instruction_without_sending() {
    for asset in [Asset::Sol, Asset::Spl] {
        let s = Scene::devnet(asset);
        let created = s.create_proof(1, 1);
        let (a, probe) = s.real_solver("a");
        let sent = s.sent();
        let built = a
            .client
            .instructions()
            .solve(&created.bounty, &solution(2))
            .unwrap();
        assert_eq!(s.sent(), sent, "nothing was sent");
        assert_eq!(probe.calls(), 1);
        let ours: Vec<_> = built
            .instructions
            .iter()
            .filter(|ix| ix.program_id == program_id())
            .collect();
        assert_eq!(ours.len(), 1);
        let ix = ours[0];
        assert_eq!(ix.data[0], if asset == Asset::Sol { 9 } else { 10 });
        assert_eq!(
            u32::from_le_bytes(ix.data[1..5].try_into().unwrap()),
            192,
            "the proof's length, then the proof"
        );
        assert_eq!(ix.data.len(), 5 + 192);
        assert!(built.compute_units > 0);
        // The bytes of the instruction give no solution away.
        assert!(!built
            .instructions
            .iter()
            .any(|ix| ix.data.windows(16).any(|w| w == solution(2).as_slice())));
        // Its Debug says nothing of the data.
        let text = format!("{built:?}");
        assert!(!text.contains("data: ["), "{text}");
        // The instructions work when a transaction carries them.
        let w = &s.w;
        let before = w.snapshot(&[a.address(), s.pot(&created.bounty)]);
        w.send_raw_ok(&a.p, &built.instructions, &[]);
        let after = w.snapshot(&[a.address(), s.pot(&created.bounty)]);
        assert_ne!(before.balances, after.balances);
        assert!(s.record(&created.bounty, &a.address()).is_some());
    }
}

// ---------------------------------------------------------------------------------------------
// A commit-reveal bounty
// ---------------------------------------------------------------------------------------------

#[test]
fn solve_on_a_commit_reveal_bounty_is_a_commit_and_needs_no_prover() {
    let s = Scene::devnet(Asset::Sol);
    let created = s.create(1, 1);
    let probe = Probe::never();
    let a = s.prover_solver("a", &[dynamic(&probe)]);
    let plain = s.solver("plain");
    for who in [&a, &plain] {
        let result = who.client.solve(&created.bounty, &solution(2)).unwrap();
        let SolveResult::Committed(committed) = result else {
            panic!("a commit-reveal bounty is committed to, got {result:?}");
        };
        assert_eq!(
            committed.commitment,
            commitment(&created.bounty, &who.address(), &solution(2))
        );
        assert!(committed.transaction.is_some());
        assert_eq!(committed.storage, StoreKind::Memory);
        assert!(s.w.has_submission(&created.bounty, &who.address()));
    }
    assert_eq!(probe.calls(), 0, "the prover is not used");
    // The caller goes on with reveal.
    s.w.warp_to(OPENS);
    let revealed = a.client.reveal(&created.bounty).unwrap();
    assert_eq!(revealed.outcome, RevealOutcome::Revealed);
    assert!(s.record(&created.bounty, &a.address()).is_none());
}

#[test]
fn solve_on_a_commit_reveal_bounty_passes_replace_and_memory_only_on() {
    let s = Scene::devnet(Asset::Sol);
    let created = s
        .client
        .create_bounty(CreateBounty {
            board: open_puzzle(2),
            prize: s.prize(),
            winners: 1,
            schedule: schedule(),
            id: Some(1),
        })
        .unwrap();
    let a = s.solver("a");
    a.client.solve(&created.bounty, &solution(2)).unwrap();
    // A different solution is refused unless the call agrees to replace, as `commit` does.
    let other = other_solution(2);
    let mut input = Solve::new(created.bounty, &other);
    assert!(matches!(
        err_of(a.client.solve_with(input, &ActionOptions::default())),
        Error::ReplaceRequired { .. }
    ));
    input.replace = Replace::Any;
    let result = a
        .client
        .solve_with(input, &ActionOptions::default())
        .unwrap();
    assert!(matches!(result, SolveResult::Committed(_)));
}
