//! The forms of the actions that return instructions. The tests send the instructions themselves
//! and check what they do, and that the forms sign and send nothing.

use ::litesvm::types::TransactionResult;
use solana_address::Address;
use solana_instruction::{AccountMeta, Instruction};
use solana_keypair::Keypair;
use solana_signer::Signer;
use solana_transaction::Transaction;
use sudoku_bounty_sdk::*;

use crate::check::*;
use crate::per_asset;
use crate::scene::*;
use crate::world::*;

/// Sends `built` as one transaction paid by `payer`, with a compute limit and a price in front.
fn send_built(
    w: &World,
    payer: &Party,
    built: &BuiltInstructions,
    signers: &[&Party],
) -> TransactionResult {
    let mut ixs = vec![
        Instruction {
            program_id: compute_budget_program(),
            accounts: vec![],
            data: [&[2u8][..], &built.compute_units.to_le_bytes()].concat(),
        },
        Instruction {
            program_id: compute_budget_program(),
            accounts: vec![],
            data: [&[3u8][..], &1_000u64.to_le_bytes()].concat(),
        },
    ];
    ixs.extend(built.instructions.iter().cloned());
    let mut all: Vec<&Keypair> = vec![&payer.keypair];
    all.extend(signers.iter().map(|p| &p.keypair));
    all.dedup_by_key(|k| k.pubkey());
    let mut svm = lock(&w.svm);
    let tx = Transaction::new_signed_with_payer(
        &ixs,
        Some(&payer.address),
        &all,
        svm.latest_blockhash(),
    );
    let r = svm.send_transaction(tx);
    svm.expire_blockhash();
    r
}

#[track_caller]
fn send_ok(w: &World, payer: &Party, built: &BuiltInstructions, signers: &[&Party]) -> u64 {
    match send_built(w, payer, built, signers) {
        Ok(meta) => {
            assert!(
                meta.compute_units_consumed <= u64::from(built.compute_units),
                "the form's limit {} is below the {} units used",
                built.compute_units,
                meta.compute_units_consumed
            );
            meta.fee
        }
        Err(f) => panic!(
            "the built instructions failed: {:?}\n{}",
            f.err,
            f.meta.pretty_logs()
        ),
    }
}

fn meta(a: &Address, signer: bool, writable: bool) -> AccountMeta {
    AccountMeta {
        pubkey: *a,
        is_signer: signer,
        is_writable: writable,
    }
}

fn program_ixs(built: &BuiltInstructions) -> Vec<&Instruction> {
    built
        .instructions
        .iter()
        .filter(|i| i.program_id == program_id())
        .collect()
}

fn discriminators(built: &BuiltInstructions) -> Vec<(Address, u8)> {
    built
        .instructions
        .iter()
        .map(|i| (i.program_id, i.data[0]))
        .collect()
}

fn no_budget_instructions(built: &BuiltInstructions) {
    assert!(
        built
            .instructions
            .iter()
            .all(|i| i.program_id != compute_budget_program()),
        "the compute budget instructions are the caller's: {built:?}"
    );
    assert!(built.compute_units > 0);
}

fn create_form(asset: Asset) {
    let s = Scene::new(asset);
    let w = &s.w;
    let creator = s.creator.address;
    let input = s.input(3, 0xfeed);
    let sent = s.sent();
    let built = s.client.instructions().create_bounty(&input).unwrap();
    assert_eq!(s.sent(), sent, "the form sends nothing");
    let bounty = bounty_pda(&creator, 0xfeed).0;
    assert_eq!((built.bounty, built.id), (bounty, 0xfeed));
    assert_eq!(built.deadlines, default_deadlines());
    no_budget_instructions(&built.built);
    let ixs = program_ixs(&built.built);
    assert_eq!(ixs.len(), 1);
    let ix = ixs[0];
    let expected_accounts = if let (Some(program), Some(mint)) = (s.program(), s.mint) {
        assert_eq!(ix.data[0], 1);
        vec![
            meta(&creator, true, true),
            meta(&bounty, false, true),
            meta(&mint, false, false),
            meta(&ata(&creator, &program, &mint), false, true),
            meta(&ata(&bounty, &program, &mint), false, true),
            meta(&program, false, false),
            meta(&ata_program(), false, false),
            meta(&system_program(), false, false),
        ]
    } else {
        assert_eq!(ix.data[0], 0);
        vec![
            meta(&creator, true, true),
            meta(&bounty, false, true),
            meta(&system_program(), false, false),
        ]
    };
    assert_eq!(ix.accounts, expected_accounts);
    // Arguments, little-endian: id, box side, winners, mode, schemes, prize, deadlines, cells.
    let d = &ix.data;
    assert_eq!(u64::from_le_bytes(d[1..9].try_into().unwrap()), 0xfeed);
    assert_eq!((d[9], d[10], d[11]), (2, 3, 0));
    assert_eq!(u16::from_le_bytes(d[12..14].try_into().unwrap()), 0);
    assert_eq!(
        u64::from_le_bytes(d[14..22].try_into().unwrap()),
        asset.prize()
    );
    assert_eq!(i64::from_le_bytes(d[22..30].try_into().unwrap()), CD);
    assert_eq!(i64::from_le_bytes(d[30..38].try_into().unwrap()), RD);
    assert_eq!(u32::from_le_bytes(d[38..42].try_into().unwrap()), 16);
    assert_eq!(&d[42..], &givens(2)[..]);
    assert!(!w.exists(&bounty));

    let before = w.snapshot(&s.track(&bounty, &[&creator]));
    let fee = i128::from(send_ok(w, &s.creator, &built.built, &[]));
    let total = i128::from(asset.prize()) * 3;
    let rent_b = i128::from(s.rent_bounty());
    let mut expected = vec![(bounty, sol(rent_b))];
    if asset.is_token() {
        let vault_rent = i128::from(w.rent(w.data(&s.vault(&bounty)).len()));
        expected.push((creator, sol(-fee - rent_b - vault_rent)));
        expected.push((s.vault(&bounty), both(vault_rent, total)));
        expected.push((s.ata_of(&creator), tok(-total)));
    } else {
        expected.push((creator, sol(-fee - rent_b - total)));
        expected.push((bounty, sol(total)));
    }
    w.assert_changes("create from the form", &before, &expected);
    assert_eq!(w.bounty_view(&bounty).max_winners, 3);
}
per_asset!(create_instructions, create_form);

fn commit_and_reveal_forms(asset: Asset) {
    let s = Scene::new(asset);
    let w = &s.w;
    // A board without givens, so that a solution that fits another commitment is still valid.
    let bounty = s
        .client
        .create_bounty(CreateBounty {
            board: open_puzzle(2),
            ..s.input(2, 1)
        })
        .unwrap()
        .bounty;
    s.label_bounty(&bounty);
    let a = s.solver("a");
    let right = solution(2);

    // commit
    let built = a.client.instructions().commit(&bounty, &right).unwrap();
    no_budget_instructions(&built);
    assert_eq!(
        a.client
            .store()
            .list(&SolutionFilter::default())
            .unwrap()
            .len(),
        0,
        "stores nothing"
    );
    let sub = submission_pda(&bounty, &a.address()).0;
    let ix = &built.instructions[0];
    assert_eq!(built.instructions.len(), 1);
    assert_eq!(ix.program_id, program_id());
    assert_eq!(
        ix.accounts,
        vec![
            meta(&a.address(), true, true),
            meta(&bounty, false, true),
            meta(&sub, false, true),
            meta(&system_program(), false, false),
        ]
    );
    assert_eq!(ix.data[0], 2);
    assert_eq!(
        &ix.data[1..],
        &commitment(&bounty, &a.address(), &right)[..]
    );
    // It looks for no earlier commit: the same call after a commit gives the same instructions.
    let before = w.snapshot(&s.track(&bounty, &[&a.address()]));
    let fee = i128::from(send_ok(w, &a.p, &built, &[]));
    w.assert_changes(
        "commit from the form",
        &before,
        &s.commit_deltas(&bounty, &a.address(), fee),
    );
    assert_eq!(
        a.client.instructions().commit(&bounty, &right).unwrap(),
        built
    );
    assert_eq!(w.submission_view(&bounty, &a.address()).seq, 0);

    // reveal: not before reveals open.
    let sent = s.sent();
    wrong_phase(
        a.client.instructions().reveal(&Reveal::new(bounty)),
        ProgramError::RevealNotOpen,
    );
    w.warp_to(OPENS);
    // Nobody stored the solution of a form-made commit, so it has to be given.
    match err_of(a.client.instructions().reveal(&Reveal::new(bounty))) {
        Error::SolutionNotFound { .. } => {}
        e => panic!("expected SolutionNotFound, got {e:?}"),
    }
    let built = a
        .client
        .instructions()
        .reveal(&Reveal {
            solution: Some(&right),
            ..Reveal::new(bounty)
        })
        .unwrap();
    assert_eq!(s.sent(), sent, "the forms send nothing");
    no_budget_instructions(&built);
    let got = discriminators(&built);
    let mut expected = vec![(program_id(), 3)];
    if asset.is_token() {
        // The winner has no token account yet: it is created first, then the claim.
        expected.push((ata_program(), 1));
        expected.push((program_id(), 5));
    } else {
        expected.push((program_id(), 4));
    }
    assert_eq!(got, expected);
    let reveal_ix = &built.instructions[0];
    assert_eq!(
        reveal_ix.accounts,
        vec![
            meta(&a.address(), true, false),
            meta(&bounty, false, true),
            meta(&sub, false, true)
        ]
    );
    assert_eq!(
        u32::from_le_bytes(reveal_ix.data[1..5].try_into().unwrap()),
        16
    );
    assert_eq!(&reveal_ix.data[5..], &right[..]);
    let claim_ix = built.instructions.last().unwrap();
    if let (Some(program), Some(mint)) = (s.program(), s.mint) {
        let create = &built.instructions[1];
        assert_eq!(
            create.accounts,
            vec![
                meta(&a.address(), true, true),
                meta(&s.ata_of(&a.address()), false, true),
                meta(&a.address(), false, false),
                meta(&mint, false, false),
                meta(&system_program(), false, false),
                meta(&program, false, false),
            ]
        );
        assert_eq!(
            claim_ix.accounts,
            vec![
                meta(&a.address(), true, true),
                meta(&bounty, false, true),
                meta(&sub, false, true),
                meta(&mint, false, false),
                meta(&s.vault(&bounty), false, true),
                meta(&s.ata_of(&a.address()), false, true),
                meta(&program, false, false),
            ]
        );
    } else {
        assert_eq!(
            claim_ix.accounts,
            vec![
                meta(&a.address(), true, true),
                meta(&bounty, false, true),
                meta(&sub, false, true)
            ]
        );
    }
    // A claim is not part of a reveal asked without one.
    let alone = a
        .client
        .instructions()
        .reveal(&Reveal {
            solution: Some(&right),
            claim: false,
            ..Reveal::new(bounty)
        })
        .unwrap();
    assert_eq!(discriminators(&alone), vec![(program_id(), 3)]);
    // A solution that does not fit the commitment.
    let open_wrong = third_solution(2);
    match err_of(a.client.instructions().reveal(&Reveal {
        solution: Some(&open_wrong),
        ..Reveal::new(bounty)
    })) {
        Error::SolutionMismatch => {}
        e => panic!("expected SolutionMismatch, got {e:?}"),
    }

    let before = w.snapshot(&s.track(&bounty, &[&a.address()]));
    let fee = i128::from(send_ok(w, &a.p, &built, &[]));
    w.assert_changes(
        "reveal with claim from the form",
        &before,
        &s.claim_deltas(&bounty, &a.address(), &a.address(), fee, &before),
    );
    assert_eq!(w.bounty_view(&bounty).claimed, 1);
}
per_asset!(commit_reveal_instructions, commit_and_reveal_forms);

fn claim_close_recover_forms(asset: Asset) {
    let s = Scene::new(asset);
    let w = &s.w;
    let creator = s.creator.address;
    let bounty = s.create(2, 1).bounty;
    let (a, b) = (s.solver("a"), s.solver("b"));
    let helper = s.solver("helper");
    let payer = w.party("payer", SOL);
    a.client.commit(&bounty, &solution(2)).unwrap();
    b.client.commit(&bounty, &solution(2)).unwrap();
    w.warp_to(OPENS);
    let no_claim = Reveal {
        claim: false,
        ..Reveal::new(bounty)
    };
    a.client
        .reveal_with(no_claim, &ActionOptions::default())
        .unwrap();
    let sub_a = submission_pda(&bounty, &a.address()).0;

    // claim, for the wallet.
    let own = a
        .client
        .instructions()
        .claim(&Claim {
            bounty,
            solver: None,
        })
        .unwrap();
    no_budget_instructions(&own);
    let expected: Vec<(Address, u8)> = if asset.is_token() {
        vec![(ata_program(), 1), (program_id(), 5)]
    } else {
        vec![(program_id(), 4)]
    };
    assert_eq!(discriminators(&own), expected);
    assert_eq!(
        own.instructions.last().unwrap().accounts[0],
        meta(&a.address(), true, true)
    );

    // claim, for another solver, by a wallet and a separate fee payer: the solver does not sign,
    // and the fee payer pays for the token account.
    let sponsored = w.client_with(Some(&helper.p), Some(&payer), None);
    let other = sponsored
        .instructions()
        .claim(&Claim {
            bounty,
            solver: Some(a.address()),
        })
        .unwrap();
    assert_eq!(discriminators(&other), expected);
    let claim_ix = other.instructions.last().unwrap();
    assert_eq!(claim_ix.accounts[0], meta(&a.address(), false, true));
    assert_eq!(claim_ix.accounts[1], meta(&bounty, false, true));
    assert_eq!(claim_ix.accounts[2], meta(&sub_a, false, true));
    if asset.is_token() {
        assert_eq!(
            other.instructions[0].accounts[0],
            meta(&payer.address, true, true)
        );
        assert_eq!(
            other.instructions[0].accounts[2],
            meta(&a.address(), false, false)
        );
    }
    // And without a separate fee payer the wallet is the payer.
    let unsponsored = helper
        .client
        .instructions()
        .claim(&Claim {
            bounty,
            solver: Some(a.address()),
        })
        .unwrap();
    if asset.is_token() {
        assert_eq!(
            unsponsored.instructions[0].accounts[0],
            meta(&helper.address(), true, true)
        );
    }
    assert_eq!(
        unsponsored.instructions.last().unwrap().accounts[0],
        meta(&a.address(), false, true)
    );

    let before = w.snapshot(&s.track(&bounty, &[&a.address(), &payer.address]));
    let fee = i128::from(send_ok(w, &payer, &other, &[]));
    let expected_changes = s.claim_deltas(&bounty, &a.address(), &payer.address, fee, &before);
    w.assert_changes("claim from the form", &before, &expected_changes);
    assert!(!w.has_submission(&bounty, &a.address()));
    // The ATA exists now, so a second claim would not create it: B's claim form shows that.
    // B did not reveal: the claim form refuses it.
    invalid_state(
        b.client.instructions().claim(&Claim {
            bounty,
            solver: None,
        }),
        StateReason::NotVerified,
    );

    // recover_rent
    let rec = b.client.instructions().recover_rent(&bounty);
    invalid_state(rec, StateReason::NotRecoverable);
    w.warp_to(RD);
    let rec = b.client.instructions().recover_rent(&bounty).unwrap();
    no_budget_instructions(&rec);
    assert_eq!(rec.instructions.len(), 1);
    let ix = &rec.instructions[0];
    assert_eq!(ix.data, vec![8]);
    assert_eq!(
        ix.accounts,
        vec![
            meta(&b.address(), true, true),
            meta(&submission_pda(&bounty, &b.address()).0, false, true),
            meta(&bounty, false, false),
        ]
    );
    let before = w.snapshot(&s.track(&bounty, &[&b.address()]));
    let fee = i128::from(send_ok(w, &b.p, &rec, &[]));
    let rent_s = i128::from(s.rent_submission());
    w.assert_changes(
        "recover rent from the form",
        &before,
        &[
            (b.address(), sol(rent_s - fee)),
            (submission_pda(&bounty, &b.address()).0, sol(-rent_s)),
        ],
    );

    // close_bounty: A is paid, one prize is unwon (B did not reveal).
    let built = s.client.instructions().close_bounty(&bounty).unwrap();
    no_budget_instructions(&built);
    let close = built.instructions.last().unwrap();
    if let (Some(program), Some(mint)) = (s.program(), s.mint) {
        assert_eq!(close.data, vec![7]);
        assert_eq!(
            close.accounts,
            vec![
                meta(&creator, true, true),
                meta(&bounty, false, true),
                meta(&mint, false, false),
                meta(&s.vault(&bounty), false, true),
                meta(&s.ata_of(&creator), false, true),
                meta(&program, false, false),
            ]
        );
        assert_eq!(
            built.instructions.len(),
            1,
            "the creator's token account exists"
        );
    } else {
        assert_eq!(close.data, vec![6]);
        assert_eq!(
            close.accounts,
            vec![meta(&creator, true, true), meta(&bounty, false, true)]
        );
    }
    let before = w.snapshot(&s.track(&bounty, &[&creator]));
    let fee = i128::from(send_ok(w, &s.creator, &built, &[]));
    let expected = s.close_deltas(&bounty, &creator, fee, &before, asset.prize());
    w.assert_changes("close from the form", &before, &expected);
    assert!(!w.exists(&bounty));
}
per_asset!(claim_close_recover_instructions, claim_close_recover_forms);

fn close_form_creates_the_missing_account(asset: Asset) {
    let s = Scene::new(asset);
    let w = &s.w;
    let creator = s.creator.address;
    let bounty = s.create(2, 1).bounty;
    let account = s.ata_of(&creator);
    w.put(
        &account,
        solana_account::Account {
            lamports: 0,
            data: vec![],
            owner: system_program(),
            executable: false,
            rent_epoch: 0,
        },
    );
    w.warp_to(RD);
    let built = s.client.instructions().close_bounty(&bounty).unwrap();
    assert_eq!(
        discriminators(&built),
        vec![(ata_program(), 1), (program_id(), 7)]
    );
    assert_eq!(
        built.instructions[0].accounts[0],
        meta(&creator, true, true)
    );
    send_ok(w, &s.creator, &built, &[]);
    assert_eq!(w.token_balance(&account), asset.prize() * 2);
}
#[test]
fn the_close_form_creates_the_creators_account_spl() {
    close_form_creates_the_missing_account(Asset::Spl)
}
#[test]
fn the_close_form_creates_the_creators_account_token_2022() {
    close_form_creates_the_missing_account(Asset::Token2022)
}

#[test]
fn the_forms_need_a_wallet_and_check_what_the_actions_check() {
    let s = Scene::new(Asset::Sol);
    let bounty = s.create(1, 1).bounty;
    let nobody = s.w.client_with(None, None, None);
    wallet_required(nobody.instructions().create_bounty(&s.input(1, 2)));
    wallet_required(nobody.instructions().commit(&bounty, &solution(2)));
    wallet_required(nobody.instructions().close_bounty(&bounty));
    wallet_required(nobody.instructions().recover_rent(&bounty));
    wallet_required(nobody.instructions().claim(&Claim {
        bounty,
        solver: None,
    }));
    // The create form checks the board and the schedule, as the action does.
    let bad = CreateBounty {
        board: Board::parse("1100000000000000").unwrap(),
        ..s.input(1, 3)
    };
    invalid_board(
        s.client.instructions().create_bounty(&bad),
        BoardError::InvalidGivens,
    );
    let late = CreateBounty {
        schedule: Schedule::Relative {
            commit_for: std::time::Duration::from_secs(10),
            reveal_for: std::time::Duration::from_secs(7_200),
        },
        ..s.input(1, 4)
    };
    invalid_schedule(s.client.instructions().create_bounty(&late));
    // The commit form checks the solution.
    invalid_board(
        s.client.instructions().commit(&bounty, &broken_solution(2)),
        BoardError::InvalidSolution,
    );
    // And the clock.
    s.w.warp_to(CD);
    wrong_phase(
        s.client.instructions().commit(&bounty, &solution(2)),
        ProgramError::CommitClosed,
    );
}

// ---- recover_rent: the instruction form applies the rule of the action (spec 7.2) ----

/// The action and the form refuse the same way: one typed error, with the same text, and nothing
/// is sent by either.
#[track_caller]
fn recover_refused_by_both(s: &Scene, solver: &Solver, bounty: &Address, what: &str) {
    let sent = s.sent();
    let action = solver.client.recover_rent(bounty).map(|_| ()).unwrap_err();
    let form = solver
        .client
        .instructions()
        .recover_rent(bounty)
        .map(|_| ())
        .unwrap_err();
    for error in [&action, &form] {
        match error {
            Error::InvalidState { reason, .. } => assert_eq!(
                *reason,
                StateReason::NotRecoverable,
                "{what}: another reason"
            ),
            other => panic!("{what}: expected InvalidState(NotRecoverable), got {other:?}"),
        }
    }
    assert_eq!(
        format!("{action:?}"),
        format!("{form:?}"),
        "{what}: the form refuses with another error than the action"
    );
    assert_eq!(s.sent(), sent, "{what}: nothing was sent");
    assert!(
        s.w.has_submission(bounty, &solver.address()),
        "{what}: the Submission is still there"
    );
}

/// The form builds, and what it builds closes the Submission and returns its rent.
#[track_caller]
fn recover_allowed_by_form(s: &Scene, solver: &Solver, bounty: &Address, what: &str) {
    let w = &s.w;
    let built = solver.client.instructions().recover_rent(bounty).unwrap();
    let before = w.snapshot(&s.track(bounty, &[&solver.address()]));
    let fee = i128::from(send_ok(w, &solver.p, &built, &[]));
    let rent = i128::from(s.rent_submission());
    w.assert_changes(
        what,
        &before,
        &[
            (solver.address(), sol(rent - fee)),
            (submission_pda(bounty, &solver.address()).0, sol(-rent)),
        ],
    );
    assert!(
        !w.has_submission(bounty, &solver.address()),
        "{what}: closed"
    );
}

fn recover_form_refuses_what_can_still_be_revealed_or_paid(asset: Asset) {
    let s = Scene::new(asset);
    let w = &s.w;
    let created = s.create(2, 40);
    let bounty = created.bounty;
    let (a, b) = (s.solver("a"), s.solver("b"));
    a.client.commit(&bounty, &solution(2)).unwrap();
    b.client.commit(&bounty, &solution(2)).unwrap();
    for (what, t) in [
        ("commit phase", NOW),
        ("last commit second", CD - 1),
        ("the commit deadline", CD),
        ("the gap", OPENS - 1),
        ("reveals open", OPENS),
    ] {
        w.warp_to(t.max(w.unix()));
        recover_refused_by_both(&s, &a, &bounty, what);
        recover_refused_by_both(&s, &b, &bounty, what);
    }
    // A verified winner, before the claim and after the refund of the unwon prize.
    a.client
        .reveal_with(
            Reveal {
                claim: false,
                ..Reveal::new(bounty)
            },
            &ActionOptions::default(),
        )
        .unwrap();
    // Two places and one winner: B can still take the other.
    w.warp_to(RD - 1);
    recover_refused_by_both(&s, &b, &bounty, "last reveal second");
    recover_refused_by_both(&s, &a, &bounty, "verified winner");
    w.warp_to(RD);
    recover_refused_by_both(&s, &a, &bounty, "verified winner at the reveal deadline");
    let refund = s.client.close_bounty(&bounty).unwrap();
    assert!(!refund.closed, "a winner is unpaid: the bounty stays");
    recover_refused_by_both(&s, &a, &bounty, "verified winner after the refund");
    // The other Submission never revealed and the window is over: allowed now.
    recover_allowed_by_form(&s, &b, &bounty, "recover after the refund");
}
per_asset!(
    recover_form_refuses,
    recover_form_refuses_what_can_still_be_revealed_or_paid
);

fn recover_form_allows_what_will_never_be_paid(asset: Asset) {
    let s = Scene::new(asset);
    let w = &s.w;
    // Cannot win: one place, A takes it while reveals are open.
    let created = s.create(1, 41);
    let bounty = created.bounty;
    let (a, b) = (s.solver("a"), s.solver("b"));
    a.client.commit(&bounty, &solution(2)).unwrap();
    b.client.commit(&bounty, &solution(2)).unwrap();
    w.warp_to(OPENS);
    a.client
        .reveal_with(
            Reveal {
                claim: false,
                ..Reveal::new(bounty)
            },
            &ActionOptions::default(),
        )
        .unwrap();
    assert!(w.unix() < RD);
    recover_allowed_by_form(&s, &b, &bounty, "cannot win");
}
per_asset!(
    recover_form_allows,
    recover_form_allows_what_will_never_be_paid
);

fn recover_form_allows_after_the_bounty_is_gone(asset: Asset) {
    let s = Scene::new(asset);
    let w = &s.w;
    let created = s.create(2, 42);
    let gone = created.bounty;
    let c = s.solver("c");
    c.client.commit(&gone, &solution(2)).unwrap();
    w.warp_to(RD);
    s.client.close_bounty(&gone).unwrap();
    assert!(!w.exists(&gone));
    recover_allowed_by_form(&s, &c, &gone, "the bounty is gone");
}
per_asset!(
    recover_form_gone,
    recover_form_allows_after_the_bounty_is_gone
);

fn recover_form_allows_a_submission_of_an_earlier_instance(asset: Asset) {
    let s = Scene::new(asset);
    let w = &s.w;
    let created = s.create(2, 43);
    let bounty = created.bounty;
    let old = s.solver("old");
    old.client.commit(&bounty, &solution(2)).unwrap();
    w.warp_to(RD);
    s.client.close_bounty(&bounty).unwrap();
    let again = s.create(2, 43);
    assert_eq!(again.bounty, bounty);
    // A Submission of the new instance is refused, the leftover of the old one is not.
    let fresh = s.solver("fresh");
    fresh.client.commit(&bounty, &solution(2)).unwrap();
    recover_refused_by_both(&s, &fresh, &bounty, "this instance");
    recover_allowed_by_form(&s, &old, &bounty, "an earlier instance");
}
per_asset!(
    recover_form_stale,
    recover_form_allows_a_submission_of_an_earlier_instance
);
