//! Whole lifecycles through the public client, with the real program and the real token programs,
//! moving the clock across both deadlines. Every step checks the balance of every party, the fee
//! and rent included, and what the status says.

use solana_address::Address;
use sudoku_bounty_sdk::*;

use crate::check::*;
use crate::per_asset;
use crate::scene::*;
use crate::world::*;

const N: u8 = 4;

fn status_of(s: &Solver, bounty: &Address) -> BountyStatus {
    s.client
        .status(bounty)
        .unwrap_or_else(|e| panic!("status failed: {e:?}"))
}

fn solver_side(status: &BountyStatus) -> &SolverStatus {
    status
        .solver
        .as_ref()
        .expect("the status has a solver side")
}

fn create_checks(asset: Asset) {
    let s = Scene::new(asset);
    let w = &s.w;
    let creator = s.creator.address;
    let id = 0x0123_4567_89ab_cdef;
    let bounty = bounty_pda(&creator, id).0;
    s.label_bounty(&bounty);
    let tracked = s.track(&bounty, &[&creator]);
    let before = w.snapshot(&tracked);

    let created = s.create(N, id);

    assert_eq!(created.bounty, bounty);
    assert_eq!(created.id, id);
    assert_eq!(created.deadlines, default_deadlines());
    assert_eq!(s.sent(), 1, "one transaction");
    let fee = s.fee(&created.transaction);
    let total = i128::from(asset.prize()) * i128::from(N);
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
    w.assert_changes("create", &before, &expected);

    // The bounty is what the program writes for these arguments.
    let mut spec = BountySpec::sol(creator, id, 2, givens(2));
    spec.max_winners = N;
    spec.prize = asset.prize();
    if let (Some(program), Some(mint)) = (s.program(), s.mint) {
        spec.asset = if program == token_program() { 1 } else { 2 };
        spec.mint = mint;
        spec.vault = s.vault(&bounty);
    }
    assert_eq!(w.data(&bounty), spec.to_bytes());

    // A token bounty reports its mint as read.
    match (asset.is_token(), &created.mint) {
        (false, None) => {}
        (true, Some(m)) => {
            assert_eq!(Some(m.mint), s.mint);
            assert_eq!(m.kind, asset.kind());
            assert_eq!(m.decimals, DECIMALS);
            assert_eq!(m.rejected_extensions, Vec::<String>::new());
        }
        (_, got) => panic!("{asset:?}: the created bounty reports the mint {got:?}"),
    }

    let status = s.client.status(&bounty).unwrap();
    assert_eq!(status.phase, BountyPhase::Commit);
    assert_eq!(status.deadlines, default_deadlines());
    assert_eq!(status.now, NOW);
    assert_eq!(status.context_slot, SLOT);
    assert_eq!(status.unpaid_winners, 0);
    assert!(!status.winners_final);
    assert_eq!(status.creator_action, CreatorAction::Wait { until: RD });
    let a = &status.account;
    assert_eq!(a.address, bounty);
    assert_eq!(a.asset, asset.kind());
    assert_eq!(a.board, puzzle(2));
    assert_eq!((a.max_winners, a.claimed, a.refunded), (N, 0, false));
    assert_eq!(a.creator, creator);
    assert_eq!(a.id, id);
    assert_eq!(a.prize_per_winner, asset.prize());
    assert_eq!(a.created_slot, SLOT);
    assert_eq!((a.commit_deadline, a.reveal_deadline), (CD, RD));
    assert_eq!(a.commit_count, 0);
    assert_eq!(a.winners, Vec::<u32>::new());
    assert_eq!(a.mint, s.mint);
    assert_eq!(a.vault, asset.is_token().then(|| s.vault(&bounty)));
    assert_eq!(status.mint.is_some(), asset.is_token());
}
per_asset!(create, create_checks);

fn settlement_lifecycle(asset: Asset) {
    let s = Scene::new(asset);
    let w = &s.w;
    let right = solution(2);
    let prize = asset.prize();
    let created = s.create(N, 7);
    let bounty = created.bounty;
    let rent_s = s.rent_submission();

    // Six solvers commit in order and take the sequence numbers 0 to 5.
    let [a, b, c, x, d, e, g] = ["a", "b", "c", "x", "d", "e", "g"].map(|name| s.solver(name));
    let creator = s.creator.address;
    let everyone = [
        &creator,
        &a.p.address,
        &b.p.address,
        &c.p.address,
        &x.p.address,
        &d.p.address,
        &e.p.address,
        &g.p.address,
    ];
    let tracked = s.track(&bounty, &everyone);

    for (seq, solver) in [&a, &b, &c, &x, &d, &e].into_iter().enumerate() {
        let before = w.snapshot(&tracked);
        let sent_before = s.sent();
        let r = solver.client.commit(&bounty, &right).unwrap();
        assert_eq!(s.sent(), sent_before + 1);
        assert_eq!(r.seq, Some(seq as u32));
        assert_eq!(r.commitment, commitment(&bounty, &solver.address(), &right));
        assert_eq!(r.storage, StoreKind::Memory);
        let landed = r
            .transaction
            .as_ref()
            .expect("a commit sends a transaction");
        let fee = s.fee(landed);
        w.assert_changes(
            "commit",
            &before,
            &s.commit_deltas(&bounty, &solver.address(), fee),
        );
        let sub = w.submission_view(&bounty, &solver.address());
        assert_eq!(
            (sub.state, sub.seq, sub.bounty_created_slot, sub.commitment),
            (COMMITTED, seq as u32, SLOT, r.commitment)
        );
        assert_eq!(w.bounty_view(&bounty).commit_count, seq as u32 + 1);
    }

    // While commits are open: the solver's side of the status.
    let st = status_of(&a, &bounty);
    assert_eq!(st.phase, BountyPhase::Commit);
    assert_eq!(st.account.commit_count, 6);
    let side = solver_side(&st);
    assert_eq!(side.solver, a.address());
    assert!(side.belongs_to_this_bounty);
    assert_eq!(side.outcome, SolverOutcome::Pending);
    assert_eq!(
        side.next_action,
        SolverAction::WaitForReveal {
            opens_at: OPENS,
            commit_again_until: Some(CD)
        }
    );
    assert_eq!(side.solution_stored, Some(StoreKind::Memory));
    let sub = side.submission.as_ref().expect("the Submission");
    assert_eq!(
        (sub.state, sub.seq, sub.bounty, sub.solver, sub.lamports),
        (SubmissionState::Committed, 0, bounty, a.address(), rent_s)
    );
    assert_eq!(sub.address, submission_pda(&bounty, &a.address()).0);
    assert_eq!(sub.commitment, commitment(&bounty, &a.address(), &right));
    assert_eq!(sub.bounty_created_slot, SLOT);
    // Without a wallet, a named solver still gets a solver side, and the stored solution is not
    // that client's to know.
    let nobody = w.builder().build().unwrap();
    let named = nobody
        .status_with(
            &bounty,
            &StatusOptions {
                solver: Some(a.address()),
                ..StatusOptions::default()
            },
        )
        .unwrap();
    let side = solver_side(&named);
    assert_eq!(side.solver, a.address());
    assert_eq!(side.outcome, SolverOutcome::Pending);
    assert_eq!(side.solution_stored, None);
    assert!(nobody.status(&bounty).unwrap().solver.is_none());

    // The last second of the commit phase, then the gap.
    w.warp_to(CD - 1);
    assert_eq!(status_of(&a, &bounty).phase, BountyPhase::Commit);
    w.warp_to(CD);
    let st = status_of(&a, &bounty);
    assert_eq!(st.phase, BountyPhase::Gap);
    assert_eq!(
        solver_side(&st).next_action,
        SolverAction::WaitForReveal {
            opens_at: OPENS,
            commit_again_until: None
        }
    );
    wrong_phase(a.client.commit(&bounty, &right), ProgramError::CommitClosed);

    // A reveal in the gap waits for reveals to open, by the chain's clock, then pays at once.
    w.scheduler().set_moves_time(true);
    let before = w.snapshot(&tracked);
    let sent_before = s.sent();
    let cap = Capture::default();
    let r = a
        .client
        .reveal_with(Reveal::new(bounty), &cap.options())
        .unwrap();
    w.scheduler().set_moves_time(false);
    assert!(w.unix() >= OPENS, "the call waited until reveals opened");
    for tx in &w.recording().sent()[sent_before..] {
        assert!(
            tx.unix >= OPENS,
            "a reveal was sent at {} before {OPENS}",
            tx.unix
        );
    }
    assert_eq!(r.outcome, RevealOutcome::Revealed);
    assert_eq!(
        (r.claimed, r.claim_due, r.prize),
        (true, false, Some(prize))
    );
    assert_eq!(r.claim_skipped, None);
    assert_eq!(r.seq, Some(0));
    assert_eq!(cap.labels(), vec![TransactionLabel::RevealAndClaim]);
    assert_eq!(cap.ended(), vec![(Action::Reveal, Outcome::Landed)]);
    let fee = s.fee(r.transaction.as_ref().unwrap());
    w.assert_changes(
        "reveal with claim",
        &before,
        &s.claim_deltas(&bounty, &a.address(), &a.address(), fee, &before),
    );
    assert_eq!(w.bounty_view(&bounty).winners, vec![0]);
    assert_eq!(w.bounty_view(&bounty).claimed, 1);
    assert!(!w.has_submission(&bounty, &a.address()));

    // D (seq 4, not below N) reveals alone, and its claim is due at the reveal deadline.
    let before = w.snapshot(&tracked);
    let cap = Capture::default();
    let r = d
        .client
        .reveal_with(Reveal::new(bounty), &cap.options())
        .unwrap();
    assert_eq!(r.outcome, RevealOutcome::Revealed);
    assert_eq!((r.claimed, r.claim_due, r.prize), (false, true, None));
    assert_eq!(r.claim_skipped, Some(ClaimSkipped::SeqNotBelowWinners));
    assert_eq!(cap.labels(), vec![TransactionLabel::Reveal]);
    let fee = s.fee(r.transaction.as_ref().unwrap());
    w.assert_changes("reveal alone", &before, &[(d.address(), sol(-fee))]);
    assert_eq!(w.submission_view(&bounty, &d.address()).state, VERIFIED);
    assert_eq!(w.bounty_view(&bounty).winners, vec![0, 4]);

    // C (seq 2) is paid at once.
    let before = w.snapshot(&tracked);
    let r = c.client.reveal(&bounty).unwrap();
    assert!(r.claimed);
    let fee = s.fee(r.transaction.as_ref().unwrap());
    w.assert_changes(
        "reveal with claim",
        &before,
        &s.claim_deltas(&bounty, &c.address(), &c.address(), fee, &before),
    );
    assert_eq!(w.bounty_view(&bounty).winners, vec![0, 2, 4]);

    // The solver's side in the reveal phase.
    let st = status_of(&b, &bounty);
    assert_eq!(st.phase, BountyPhase::Reveal);
    assert_eq!(st.account.winners, vec![0, 2, 4]);
    assert_eq!(st.account.claimed, 2);
    assert_eq!(st.unpaid_winners, 1);
    assert!(!st.winners_final);
    assert_eq!(st.creator_action, CreatorAction::Wait { until: RD });
    assert_eq!(
        solver_side(&st).next_action,
        SolverAction::Reveal {
            closes_at: RD,
            also_claims: true
        }
    );
    let st = status_of(&e, &bounty);
    assert_eq!(
        solver_side(&st).next_action,
        SolverAction::Reveal {
            closes_at: RD,
            also_claims: false
        }
    );
    let st = status_of(&d, &bounty);
    let side = solver_side(&st);
    assert_eq!(side.outcome, SolverOutcome::WonUnpaid);
    assert_eq!(
        side.next_action,
        SolverAction::WaitForClaim { opens_at: RD }
    );
    assert_eq!(
        side.solution_stored, None,
        "a revealed solution is no longer needed"
    );
    let st = status_of(&a, &bounty);
    let side = solver_side(&st);
    assert_eq!(
        side.outcome,
        SolverOutcome::None,
        "a paid winner's Submission is closed"
    );
    assert!(side.submission.is_none());
    assert_eq!(side.next_action, SolverAction::Nothing);

    // The last second of the reveal phase, then settlement.
    w.warp_to(RD - 1);
    assert_eq!(status_of(&b, &bounty).phase, BountyPhase::Reveal);
    // D's claim is not open yet, and the creator may not close.
    let sent_before = s.sent();
    wrong_phase(
        g.client.claim_with(
            Claim {
                bounty,
                solver: Some(d.address()),
            },
            &ActionOptions::default(),
        ),
        ProgramError::ClaimNotOpen,
    );
    wrong_phase(
        s.client.close_bounty(&bounty),
        ProgramError::CloseNotAllowed,
    );
    assert_eq!(s.sent(), sent_before, "nothing was sent");

    w.warp_to(RD);
    let st = status_of(&b, &bounty);
    assert_eq!(st.phase, BountyPhase::Settlement);
    assert!(st.winners_final);
    assert_eq!(st.unpaid_winners, 1);
    assert_eq!(st.refundable, prize);
    assert_eq!(
        st.creator_action,
        CreatorAction::Close {
            refund: prize,
            closes_accounts: false
        }
    );
    for who in [&b, &x, &e] {
        let st = status_of(who, &bounty);
        let side = solver_side(&st);
        assert_eq!(
            side.outcome,
            SolverOutcome::Missed,
            "{}",
            w.name(&who.address())
        );
        assert_eq!(side.next_action, SolverAction::RecoverRent);
    }
    let st = status_of(&d, &bounty);
    assert_eq!(solver_side(&st).next_action, SolverAction::Claim);
    wrong_phase(b.client.reveal(&bounty), ProgramError::RevealClosed);
    wrong_phase(b.client.commit(&bounty, &right), ProgramError::CommitClosed);

    // A solver whose Submission cannot be paid cannot close the bounty, and the creator only.
    invalid_state(g.client.close_bounty(&bounty), StateReason::NotCreator);

    // The creator takes back the prize nobody won. D is unpaid, so the accounts stay.
    let before = w.snapshot(&tracked);
    let r = s.client.close_bounty(&bounty).unwrap();
    assert_eq!((r.refunded, r.closed, r.unpaid_winners), (prize, false, 1));
    let fee = s.fee(&r.transaction);
    let mut expected = s.pay(&bounty, &creator, prize);
    expected.push((creator, sol(-fee)));
    w.assert_changes("refund", &before, &expected);
    assert_eq!(w.bounty_view(&bounty).refunded, 1);
    let st = status_of(&d, &bounty);
    assert_eq!(st.refundable, 0);
    assert_eq!(st.creator_action, CreatorAction::PayWinners { unpaid: 1 });

    // Somebody else pays D.
    let before = w.snapshot(&tracked);
    let r = g
        .client
        .claim_with(
            Claim {
                bounty,
                solver: Some(d.address()),
            },
            &ActionOptions::default(),
        )
        .unwrap();
    assert_eq!(
        (r.solver, r.prize, r.rent_returned),
        (d.address(), prize, rent_s)
    );
    let fee = s.fee(&r.transaction);
    w.assert_changes(
        "claim for another solver",
        &before,
        &s.claim_deltas(&bounty, &d.address(), &g.address(), fee, &before),
    );
    assert_eq!(w.bounty_view(&bounty).claimed, 3);
    let st = status_of(&d, &bounty);
    assert_eq!(st.phase, BountyPhase::Closed);
    assert_eq!(st.unpaid_winners, 0);
    assert_eq!(
        st.creator_action,
        CreatorAction::Close {
            refund: 0,
            closes_accounts: true
        }
    );
    // D cannot claim again, and D's Submission is gone.
    invalid_state(d.client.claim(&bounty), StateReason::NoSubmission);

    // Everyone whose Submission will not be paid gets the rent back.
    for who in [&b, &x, &e] {
        let before = w.snapshot(&tracked);
        let r = who.client.recover_rent(&bounty).unwrap();
        assert_eq!(r.rent_returned, rent_s);
        let fee = s.fee(&r.transaction);
        w.assert_changes(
            "recover rent",
            &before,
            &[
                (who.address(), sol(i128::from(rent_s) - fee)),
                (
                    submission_pda(&bounty, &who.address()).0,
                    sol(-i128::from(rent_s)),
                ),
            ],
        );
        assert!(!w.has_submission(&bounty, &who.address()));
    }
    invalid_state(b.client.recover_rent(&bounty), StateReason::NoSubmission);

    // The last close returns the rent of the Bounty, and of the vault.
    let before = w.snapshot(&tracked);
    let r = s.client.close_bounty(&bounty).unwrap();
    assert_eq!((r.refunded, r.closed, r.unpaid_winners), (0, true, 0));
    let fee = s.fee(&r.transaction);
    let back = i128::from(before.balances[&bounty].0);
    let mut expected = vec![(bounty, sol(-back)), (creator, sol(back - fee))];
    if asset.is_token() {
        let vault = s.vault(&bounty);
        let vault_lamports = i128::from(before.balances[&vault].0);
        expected.push((vault, sol(-vault_lamports)));
        expected.push((creator, sol(vault_lamports)));
        assert_eq!(before.balances[&vault].1, 0, "the vault holds nothing now");
    }
    w.assert_changes("final close", &before, &expected);
    assert!(!w.exists(&bounty));
    if asset.is_token() {
        assert!(!w.exists(&s.vault(&bounty)), "the vault is closed");
    }
    invalid_account(s.client.status(&bounty), AccountReason::NotFound);
}
per_asset!(settlement, settlement_lifecycle);
