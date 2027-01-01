//! `solve` with a real proof of the STARK scheme, which is uploaded first (spec 7.5 "Proofs that
//! are uploaded", 15.10, 15.17): paid once, the record written, the upload gone and its rent back,
//! in one submitting transaction that also closes the upload.

use std::collections::HashSet;

use solana_address::Address;
use solana_transaction::Transaction;
use sudoku_bounty_sdk::*;

use crate::per_asset;
use crate::scene::*;
use crate::support::*;
use crate::upload_support::*;
use crate::world::*;

/// The fee of every distinct transaction the recording holds that `payer` pays.
fn fees_of(s: &Scene, payer: &Address) -> i128 {
    let mut seen = HashSet::new();
    s.w.recording()
        .sent()
        .iter()
        .filter(|t| t.info.fee_payer == *payer && seen.insert(t.tx.signatures[0]))
        .map(|t| i128::from(t.info.expected_fee()))
        .sum()
}

/// The distinct transactions of the program that a call sent, in order.
fn distinct_sent(s: &Scene) -> Vec<(Transaction, TxInfo, Option<u64>)> {
    let mut seen = HashSet::new();
    s.w.recording()
        .sent()
        .into_iter()
        .filter(|t| seen.insert(t.tx.signatures[0]))
        .map(|t| (t.tx, t.info, t.consumed))
        .collect()
}

/// Every transaction fits (spec 5.8) and its limit covers what it used (spec 7.5, "compute").
#[track_caller]
fn assert_sizes_and_limits(s: &Scene, from: usize) {
    for (tx, info, consumed) in distinct_sent(s).into_iter().skip(from) {
        assert!(
            info.size <= TX_LIMIT,
            "{:?} is {} bytes, more than {TX_LIMIT}",
            discriminators(&tx),
            info.size
        );
        let limit = u64::from(info.limit.expect("a compute limit is set"));
        assert!(
            limit <= 1_400_000,
            "a transaction's limit is at most 1.4 million"
        );
        let used = consumed.expect("the runtime reported the units used");
        assert!(
            used <= limit,
            "{:?} used {used} units and had {limit}",
            discriminators(&tx)
        );
        assert!(info.price.is_some(), "a price per compute unit is set");
    }
}

fn a_stark_proof_is_uploaded_submitted_and_paid_once(asset: Asset) {
    let s = Scene::devnet(asset);
    let bounty = create_stark(&s, 2, 1);
    let (a, probe) = stark_solver(&s, "a");
    let me = a.address();
    let mut watch = s.track_proof(&bounty, &[&me, &s.creator.address]);
    watch.push(upload_pda(&bounty, &me).0);
    let before = s.w.snapshot(&watch);
    let capture = Capture::default();
    let sent_before = s.sent();
    let solved = a
        .client
        .solve_with(Solve::new(bounty, &solution(2)), &capture.options())
        .unwrap();
    let SolveResult::Proved(won) = solved else {
        panic!("a proof-mode bounty is proved, got {solved:?}");
    };
    assert_eq!(won.outcome, ProofOutcome::Won);
    assert_eq!(won.scheme, STARK);
    assert_eq!(won.prize, asset.prize());
    assert_eq!(probe.calls(), 1, "proved once");
    // The size of the proof of spec 15.17: the part without digests, and whole digests.
    assert!(
        (24_212..=48_660).contains(&won.proof_len) && (won.proof_len - 24_212) % 32 == 0,
        "a proof of {} bytes",
        won.proof_len
    );

    // One opening, a write for each part, and one submission that closes the upload.
    let labels = capture.labels();
    let parts = parts_of(won.proof_len, CHUNK);
    assert_eq!(labels.len(), parts + 2, "{labels:?}");
    assert_eq!(labels[0], TransactionLabel::OpenProofUpload);
    assert!(labels[1..=parts]
        .iter()
        .all(|l| *l == TransactionLabel::WriteProofUpload));
    assert_eq!(labels[parts + 1], TransactionLabel::SubmitProof);
    assert!(matches!(
        capture.ended().last(),
        Some((Action::Solve, Outcome::Landed))
    ));

    // The landed transaction is the submitting one: it submits from the upload, closes it, and
    // nothing else of the program.
    let landed = won.transaction.as_ref().expect("this call landed it");
    let submit =
        s.w.recording()
            .sent()
            .into_iter()
            .find(|t| t.tx.signatures[0] == landed.signature)
            .expect("the submitting transaction was sent");
    let submit_disc = if asset.is_token() {
        SUBMIT_UPLOADED_TOKEN
    } else {
        SUBMIT_UPLOADED_SOL
    };
    assert_eq!(
        discriminators(&submit.tx),
        vec![submit_disc, CLOSE_UPLOAD],
        "one transaction submits and closes the upload"
    );
    // The transaction carries no proof: its data is the discriminator alone.
    assert!(program_ixs(&submit.tx).iter().all(|(d, _)| d.len() == 1));

    // Every transaction fits, and its limit covers what it used.
    assert_sizes_and_limits(&s, sent_before);

    // The upload is gone and its rent is back; the prize is paid once; the record is written.
    assert!(!upload_exists(&s, &bounty, &me));
    assert_eq!(s.w.balance(&upload_pda(&bounty, &me).0), 0);
    let mut deltas = s.win_deltas(&bounty, &me, fees_of(&s, &me), &before);
    // The upload's rent went out when it was opened and came back at the close: no net change.
    deltas.push((upload_pda(&bounty, &me).0, sol(0)));
    s.w.assert_changes("a stark win", &before, &deltas);
    let record = s.record(&bounty, &me).expect("a winner record");
    assert_eq!((record[0], record[1], record.len()), (3, 1, 75));
    let view = s.w.bounty_view(&bounty);
    assert_eq!(
        (view.winners_len, view.claimed, view.mode, view.scheme),
        (1, 1, 1, STARK)
    );
    // Its fee is the one the runtime charged.
    assert_eq!(landed.fee_lamports, submit.info.expected_fee());
    // The fees of the whole call are in the results' signatures: the last one is the landed one.
    assert_eq!(landed.signatures.last(), Some(&landed.signature));
}
per_asset!(
    stark_upload_submitted_and_paid_once,
    a_stark_proof_is_uploaded_submitted_and_paid_once
);

#[test]
fn a_second_winner_on_another_wallet_has_its_own_proof_upload_and_fills_the_bounty() {
    let s = Scene::devnet(Asset::Sol);
    let bounty = create_stark(&s, 2, 1);
    let (a, _) = stark_solver(&s, "a");
    let (b, _) = stark_solver(&s, "b");
    let first = proved(solve_it(&a.client, &bounty));
    let second = proved(solve_it(&b.client, &bounty));
    assert_ne!(first.winner_record, second.winner_record);
    let view = s.w.bounty_view(&bounty);
    assert_eq!((view.winners_len, view.claimed), (2, 2));
    assert!(!upload_exists(&s, &bounty, &a.address()));
    assert!(!upload_exists(&s, &bounty, &b.address()));
    // The proofs are different: each is bound to its wallet and has its own randomness, and
    // neither is accepted for the other (spec 15.17).
    assert_eq!(s.client.status(&bounty).unwrap().phase, BountyPhase::Closed);
}

#[test]
fn several_proofs_of_different_wallets_each_fit_their_compute_limit() {
    // Compute varies with the proof (spec 15.17): the limit of each submit must cover its own.
    let s = Scene::devnet(Asset::Sol);
    let bounty = create_stark(&s, 4, 1);
    let mut used = Vec::new();
    for name in ["a", "b", "c", "d"] {
        let (who, _) = stark_solver(&s, name);
        let from = distinct_sent(&s).len();
        proved(solve_it(&who.client, &bounty));
        assert_sizes_and_limits(&s, from);
        let all = distinct_sent(&s);
        let (tx, info, consumed) = all.last().unwrap();
        assert_eq!(
            discriminators(tx),
            vec![SUBMIT_UPLOADED_SOL, CLOSE_UPLOAD],
            "the last one is the submission"
        );
        let consumed = consumed.expect("units reported");
        // The measured cost is above 491,995 units (15.17) and the limit is the measured cost plus
        // a tenth, which is above what the proof used.
        assert!(consumed > 400_000, "the verifier runs: {consumed}");
        assert!(u64::from(info.limit.unwrap()) >= consumed);
        used.push(consumed);
    }
    assert_eq!(s.w.bounty_view(&bounty).winners_len, 4);
    // A submission reading an upload costs more than a 1.4 million transaction would allow only
    // if the verifier were much dearer than measured.
    assert!(used.iter().all(|u| *u < 1_400_000));
}

#[test]
fn a_separate_fee_payer_pays_the_fees_and_the_new_token_account_and_each_write_is_smaller() {
    for asset in [Asset::Sol, Asset::Spl, Asset::Token2022] {
        let s = Scene::devnet(asset);
        let bounty = create_stark(&s, 1, 1);
        let payer = s.w.party("payer", 10 * SOL);
        let wallet = s.w.party("wallet", 10 * SOL);
        let real = Plonky3Stark::new();
        let probe = Probe::new(STARK, &[2], move |input| real.prove(input));
        let client =
            s.w.builder()
                .wallet(wallet.signer())
                .fee_payer(payer.signer())
                .prover(dynamic(&probe))
                .build()
                .unwrap();
        let me = wallet.address;
        let watch = {
            let mut v = s.track_proof(&bounty, &[&me, &payer.address]);
            v.push(upload_pda(&bounty, &me).0);
            v
        };
        let before = s.w.snapshot(&watch);
        let sent_before = s.sent();
        let won = proved(solve_it(&client, &bounty));
        assert_eq!(won.outcome, ProofOutcome::Won, "{asset:?}");
        assert_sizes_and_limits(&s, sent_before);

        let all = distinct_sent(&s);
        let writes: Vec<_> = all
            .iter()
            .filter(|(tx, _, _)| write_offset(tx).is_some())
            .collect();
        assert_eq!(
            writes.len(),
            parts_of(won.proof_len, CHUNK_PAYER),
            "a separate payer adds a signature and an address: 871 bytes a part, {asset:?}"
        );
        // The writes of a round go out on threads of their own, so the order in which the chain
        // sees them is not fixed: by the offset each names, they are the parts of the proof
        // without a gap or an overlap, each the whole 871 bytes that fit and the last the rest.
        let mut parts: Vec<(usize, usize)> = writes
            .iter()
            .map(|(tx, _, _)| {
                (
                    write_offset(tx).expect("a write"),
                    crate::upload_landing::chunk_of(tx).len(),
                )
            })
            .collect();
        parts.sort_unstable();
        let mut next = 0;
        for (i, (offset, len)) in parts.iter().enumerate() {
            assert_eq!(*offset, next, "a gap or an overlap at part {i}: {parts:?}");
            if i + 1 < parts.len() {
                assert_eq!(*len, CHUNK_PAYER, "part {i}: {parts:?}");
            }
            next += len;
        }
        assert_eq!(next, won.proof_len, "{parts:?}");
        for (_, info, _) in &writes {
            assert_eq!(info.signatures, 2, "the wallet and the payer sign");
            assert_eq!(info.fee_payer, payer.address);
        }
        // Everything is paid by the payer but the rents the wallet owes: its winner record and
        // the upload, which comes back.
        let fees = fees_of(&s, &payer.address);
        let fee_of_wallet = fees_of(&s, &me);
        assert_eq!(fee_of_wallet, 0, "the wallet pays no fee");
        let rent_r = i128::from(s.w.rent(WINNER_RECORD_LEN));
        let mut expect = s.pay(&bounty, &me, asset.prize());
        expect.push((me, sol(-rent_r)));
        expect.push((winner_pda(&bounty, &me).0, sol(rent_r)));
        let mut payer_out = fees;
        if asset.is_token() {
            // The winner needs a new token account, and the fee payer pays its rent.
            let account = s.ata_of(&me);
            let rent = i128::from(s.new_account_rent(&before, &account));
            assert!(rent > 0, "{asset:?}: the winner had no token account");
            payer_out += rent;
            expect.push((account, sol(rent)));
        }
        expect.push((payer.address, sol(-payer_out)));
        expect.push((upload_pda(&bounty, &me).0, sol(0)));
        s.w.assert_changes("a win with a fee payer", &before, &expect);
        assert!(!upload_exists(&s, &bounty, &me));
    }
}

#[test]
fn a_stark_bounty_of_a_token_needs_no_token_account_made_before_the_solve() {
    // The winner has no associated token account: the submitting transaction creates it.
    let s = Scene::devnet(Asset::Spl);
    let bounty = create_stark(&s, 1, 1);
    let (a, _) = stark_solver(&s, "a");
    let account = s.ata_of(&a.address());
    assert!(!s.w.exists(&account));
    let won = proved(solve_it(&a.client, &bounty));
    let landed = won.transaction.as_ref().unwrap();
    assert!(s.w.exists(&account));
    assert_eq!(s.w.token_balance(&account), TOKEN_PRIZE);
    // The creation is in the submitting transaction, before the submission.
    let tx =
        s.w.recording()
            .sent()
            .into_iter()
            .find(|t| t.tx.signatures[0] == landed.signature)
            .unwrap()
            .tx;
    let programs: Vec<Address> = TxInfo::of(&tx)
        .instructions
        .iter()
        .map(|(p, _, _)| *p)
        .collect();
    assert_eq!(
        programs,
        vec![ata_program(), program_id(), program_id()],
        "create the account, submit, close the upload"
    );
}
