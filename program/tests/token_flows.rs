//! Token lifecycles in LiteSVM with the real SPL Token, Token-2022 and
//! Associated Token Account programs, the clock moved across both deadlines,
//! and the mint matrix of spec 9. A separate fee payer pays transaction fees,
//! so every lamport and token balance is asserted exactly.

mod common;

use common::code::*;
use common::token::codes::*;
use common::token::*;
use common::*;
use solana_account::Account;
use solana_keypair::Keypair;
use solana_signer::Signer;

/// Reveals and claims for solver `i` in one transaction, as the SDK does.
fn reveal_and_claim(w: &mut TokenWorld, i: usize, dest: &solana_address::Address, signs: bool) {
    let ixs = [w.reveal_ix(i), w.claim_ix(i, dest, signs)];
    let signer = Keypair::try_from(&w.solvers[i].to_bytes()[..]).unwrap();
    w.env.send_ok(&ixs, &[&signer]);
}

fn pk_of(w: &TokenWorld, i: usize) -> solana_address::Address {
    w.solvers[i].pubkey()
}

// ---------------------------------------------------------------------------
// Lifecycle on each accepted mint
// ---------------------------------------------------------------------------

#[test]
fn token_flow_early_claims_then_refund_and_final_close_on_each_accepted_mint() {
    for kind in ACCEPTED {
        let mut w = TokenWorld::new(kind, 3, 3);
        let creator = pk(&w.creator);

        // Creation.
        let vault_rent = w.env.balance(&w.vault);
        let vault_len = w.env.account(&w.vault).unwrap().data.len();
        assert_eq!(
            vault_rent,
            w.env.rent(vault_len),
            "{kind:?}: vault is rent exempt"
        );
        assert_eq!(w.env.account(&w.vault).unwrap().owner, kind.program());
        assert_eq!(w.tokens(&w.vault), 3 * TOKEN_PRIZE);
        assert_eq!(w.tokens(&w.creator_ta), CREATOR_TOKENS - 3 * TOKEN_PRIZE);
        assert_eq!(
            w.env.balance(&w.bounty),
            w.r,
            "a token bounty holds only its rent"
        );
        assert_eq!(w.lamports(&w.creator), 10 * SOL - w.r - vault_rent);
        let state = w.env.bounty_state(&w.bounty);
        assert_eq!(
            (state.asset, state.mint, state.vault),
            (kind.asset(), w.mint, w.vault)
        );

        // Commit phase.
        w.env.set_time(NOW + 10);
        for i in 0..3 {
            w.commit(i);
        }
        w.env.set_time(REVEAL_OPENS);

        // Solver 0: reveal and claim in one transaction, signed, to an account of
        // theirs that is not the associated one.
        let d0 = w.plain_account(&pk_of(&w, 0), 7);
        reveal_and_claim(&mut w, 0, &d0, true);
        assert_eq!(w.tokens(&d0), 7 + TOKEN_PRIZE);
        assert_eq!(w.tokens(&w.vault), 2 * TOKEN_PRIZE);
        assert_eq!(w.lamports(&w.solvers[0]), SOL, "submission rent came back");
        assert!(w.is_closed(&w.sub(0)));

        // Solver 1: reveal. An unsigned claim to a non-associated account fails.
        let ix = w.reveal_ix(1);
        let s1 = Keypair::try_from(&w.solvers[1].to_bytes()[..]).unwrap();
        w.env.send_ok(&[ix], &[&s1]);
        let s1_owner = pk_of(&w, 1);
        let other = w.plain_account(&s1_owner, 0);
        let ix = w.claim_ix(1, &other, false);
        w.env.send_err(&[ix], &[], 0, custom(DESTINATION_NOT_OWNED));
        assert_eq!(w.tokens(&other), 0);
        assert_eq!(w.tokens(&w.vault), 2 * TOKEN_PRIZE);
        // The same claim to the associated account, sent by a third party.
        let ata1 = w.create_ata(&s1_owner);
        let ix = w.claim_ix(1, &ata1, false);
        w.env.send_ok(&[ix], &[]);
        assert_eq!(w.tokens(&ata1), TOKEN_PRIZE);
        assert_eq!(w.tokens(&w.vault), TOKEN_PRIZE);
        assert_eq!(w.lamports(&w.solvers[1]), SOL, "rent back to the solver");
        assert!(w.is_closed(&w.sub(1)));
        assert_eq!(w.env.balance(&w.bounty), w.r);

        // Two of three prizes are paid; the creator cannot close or refund yet.
        let ix = w.close_ix(&w.creator_ta);
        w.env
            .send_err(&[ix], &[&w.creator], 0, custom(CLOSE_NOT_ALLOWED));
        assert_eq!(w.tokens(&w.vault), TOKEN_PRIZE);

        // From the reveal deadline: the unwon prize is refunded, every winner is
        // paid, so the vault and the bounty close in the same transaction.
        w.env.set_time(RD);
        let ix = w.close_ix(&w.creator_ta);
        w.env.send_ok(&[ix], &[&w.creator]);
        assert_eq!(w.tokens(&w.creator_ta), CREATOR_TOKENS - 2 * TOKEN_PRIZE);
        assert!(w.is_closed(&w.vault), "{kind:?}: vault closed");
        assert!(w.is_closed(&w.bounty));
        assert_eq!(
            w.lamports(&w.creator),
            10 * SOL,
            "every lamport of rent came back"
        );
        assert_eq!(
            w.tokens(&d0) + w.tokens(&ata1) + w.tokens(&w.creator_ta),
            CREATOR_TOKENS + 7
        );

        // Solver 2 never revealed: rent back, bounty gone.
        let ix = close_submission_ix(&pk_of(&w, 2), &w.sub(2), &w.bounty);
        let s2 = Keypair::try_from(&w.solvers[2].to_bytes()[..]).unwrap();
        w.env.send_ok(&[ix], &[&s2]);
        assert_eq!(w.lamports(&w.solvers[2]), SOL);
        let _ = creator;
    }
}

#[test]
fn token_flow_a_late_winner_keeps_the_bounty_open_until_paid() {
    for kind in ACCEPTED {
        let mut w = TokenWorld::new(kind, 2, 3);
        let vault_rent = w.env.balance(&w.vault);
        for i in 0..3 {
            w.commit(i);
        }
        w.env.set_time(REVEAL_OPENS);
        // Only seq 2 reveals; it is not below N = 2.
        let ix = w.reveal_ix(2);
        let s2 = Keypair::try_from(&w.solvers[2].to_bytes()[..]).unwrap();
        w.env.send_ok(&[ix], &[&s2]);
        let s2_owner = pk_of(&w, 2);
        let ata2 = w.create_ata(&s2_owner);
        let ix = w.claim_ix(2, &ata2, false);
        w.env.send_err(&[ix], &[], 0, custom(CLAIM_NOT_OPEN));
        w.env.set_time(RD - 1);
        let ix = w.close_ix(&w.creator_ta);
        w.env
            .send_err(&[ix], &[&w.creator], 0, custom(CLOSE_NOT_ALLOWED));

        // At the deadline the creator takes the one unwon prize; the won one and
        // both accounts stay.
        w.env.set_time(RD);
        let ix = w.close_ix(&w.creator_ta);
        w.env.send_ok(&[ix], &[&w.creator]);
        assert_eq!(
            w.tokens(&w.creator_ta),
            CREATOR_TOKENS - 2 * TOKEN_PRIZE + TOKEN_PRIZE
        );
        assert_eq!(w.tokens(&w.vault), TOKEN_PRIZE);
        assert_eq!(w.env.balance(&w.bounty), w.r);
        assert_eq!(w.env.balance(&w.vault), vault_rent);
        assert_eq!(w.env.bounty_state(&w.bounty).refunded, 1);
        // A second close changes nothing: the refund is paid once.
        let ix = w.close_ix(&w.creator_ta);
        w.env.send_ok(&[ix], &[&w.creator]);
        assert_eq!(w.tokens(&w.creator_ta), CREATOR_TOKENS - TOKEN_PRIZE);
        assert_eq!(w.tokens(&w.vault), TOKEN_PRIZE);
        assert_eq!(w.lamports(&w.creator), 10 * SOL - w.r - vault_rent);

        // The winner is paid by a claim another wallet sends.
        let ix = w.claim_ix(2, &ata2, false);
        w.env.send_ok(&[ix], &[]);
        assert_eq!(w.tokens(&ata2), TOKEN_PRIZE);
        assert_eq!(w.tokens(&w.vault), 0);
        assert_eq!(w.lamports(&w.solvers[2]), SOL);

        // Now the close finishes: vault and bounty rent come back.
        let ix = w.close_ix(&w.creator_ta);
        w.env.send_ok(&[ix], &[&w.creator]);
        assert!(w.is_closed(&w.vault));
        assert!(w.is_closed(&w.bounty));
        assert_eq!(w.lamports(&w.creator), 10 * SOL);
        assert_eq!(w.tokens(&w.creator_ta), CREATOR_TOKENS - TOKEN_PRIZE);
    }
}

#[test]
fn token_flow_no_winner_returns_every_token_and_every_lamport() {
    for kind in ACCEPTED {
        let mut w = TokenWorld::new(kind, 3, 1);
        w.commit(0);
        w.env.set_time(RD - 1);
        let ix = w.close_ix(&w.creator_ta);
        w.env
            .send_err(&[ix], &[&w.creator], 0, custom(CLOSE_NOT_ALLOWED));
        w.env.set_time(RD);
        let ix = w.close_ix(&w.creator_ta);
        w.env.send_ok(&[ix], &[&w.creator]);
        assert_eq!(w.tokens(&w.creator_ta), CREATOR_TOKENS);
        assert_eq!(w.lamports(&w.creator), 10 * SOL);
        assert!(w.is_closed(&w.vault) && w.is_closed(&w.bounty));
    }
}

#[test]
fn token_flow_the_refund_goes_to_any_account_of_the_creator() {
    let mut w = TokenWorld::new(MintKind::Spl, 1, 0);
    w.env.set_time(RD);
    let creator = pk(&w.creator);
    let other = w.plain_account(&creator, 5);
    let ix = w.close_ix(&other);
    w.env.send_ok(&[ix], &[&w.creator]);
    assert_eq!(w.tokens(&other), 5 + TOKEN_PRIZE);
    assert_eq!(w.tokens(&w.creator_ta), CREATOR_TOKENS - TOKEN_PRIZE);
}

#[test]
fn token_flow_transfers_use_the_mints_decimals() {
    // TransferChecked carries the mint's decimals; a mint with none and one with
    // nine behave like the six-decimal one.
    for decimals in [0u8, 9] {
        let mint = Account {
            lamports: 100_000_000,
            data: mint_bytes(&unique(), decimals, &[]),
            owner: token_program(),
            executable: false,
            rent_epoch: 0,
        };
        let mut w = TokenWorld::prepare(token_program(), mint, 1, 1);
        w.create();
        assert_eq!(w.tokens(&w.vault), TOKEN_PRIZE);
        w.commit(0);
        w.env.set_time(REVEAL_OPENS);
        let d = w.plain_account(&pk_of(&w, 0), 0);
        reveal_and_claim(&mut w, 0, &d, true);
        assert_eq!(w.tokens(&d), TOKEN_PRIZE);
        let ix = w.close_ix(&w.creator_ta);
        w.env.send_ok(&[ix], &[&w.creator]);
        assert!(w.is_closed(&w.vault) && w.is_closed(&w.bounty));
    }
}

#[test]
fn token_flow_a_sixteen_by_sixteen_token_bounty_fits_in_one_reveal_and_claim() {
    let mut w = TokenWorld::prepare(token_program(), MintKind::Spl.mint_account(&unique()), 1, 1);
    w.args.box_side = 4;
    w.args.cells = givens(4);
    w.create();
    let sol = solution(4);
    let kp = Keypair::try_from(&w.solvers[0].to_bytes()[..]).unwrap();
    w.env.commit_solution(&kp, &w.bounty, &sol);
    w.env.set_time(REVEAL_OPENS);
    let d = w.plain_account(&pk_of(&w, 0), 0);
    let ixs = [
        w.env.reveal_ix(&kp, &w.bounty, &sol),
        w.claim_ix(0, &d, true),
    ];
    w.env.send_ok(&ixs, &[&kp]);
    assert_eq!(w.tokens(&d), TOKEN_PRIZE);
}

// ---------------------------------------------------------------------------
// The matrix of rejected mints (spec 5.6, 9)
// ---------------------------------------------------------------------------

fn creation_of_a_bounty_on(entries: &[u8]) -> (TokenWorld, solana_address::Address) {
    let program = token_2022_program();
    let mut w = TokenWorld::prepare(program, mint_account(&program, &unique(), entries), 2, 0);
    let ix = w.create_ix();
    let creator = Keypair::try_from(&w.creator.to_bytes()[..]).unwrap();
    w.env
        .send_err(&[ix], &[&creator], 0, custom(UNSUPPORTED_MINT_EXTENSION));
    let bounty = w.bounty;
    (w, bounty)
}

fn assert_nothing_happened(w: &TokenWorld) {
    assert!(w.env.account(&w.bounty).is_none(), "no bounty was created");
    assert!(w.env.account(&w.vault).is_none(), "no vault was created");
    assert_eq!(w.tokens(&w.creator_ta), CREATOR_TOKENS);
    assert_eq!(w.lamports(&w.creator), 10 * SOL);
}

#[test]
fn token_matrix_each_rejected_extension_fails_creation_and_moves_nothing() {
    for (name, ty) in ext::REJECTED {
        let (w, _) = creation_of_a_bounty_on(&tlv(ty));
        assert_nothing_happened(&w);
        let _ = name;
    }
}

#[test]
fn token_matrix_an_unknown_extension_type_fails_creation() {
    for ty in [29u16, 30, 64, 1000, u16::MAX] {
        let (w, _) = creation_of_a_bounty_on(&tlv(ty));
        assert_nothing_happened(&w);
    }
}

#[test]
fn token_matrix_a_rejected_extension_next_to_allowed_ones_fails_creation() {
    for (_, ty) in ext::REJECTED {
        let mut entries: Vec<u8> = ext::ALLOWED.iter().flat_map(|t| tlv(*t)).collect();
        entries.extend(tlv(ty));
        let (w, _) = creation_of_a_bounty_on(&entries);
        assert_nothing_happened(&w);
    }
}

#[test]
fn token_matrix_each_allowed_extension_alone_is_accepted() {
    for ty in ext::ALLOWED {
        let program = token_2022_program();
        let mut w = TokenWorld::prepare(program, mint_account(&program, &unique(), &tlv(ty)), 1, 1);
        w.create();
        assert_eq!(w.tokens(&w.vault), TOKEN_PRIZE, "extension {ty}");
        // And it pays out.
        w.commit(0);
        w.env.set_time(REVEAL_OPENS);
        let d = w.plain_account(&pk_of(&w, 0), 0);
        reveal_and_claim(&mut w, 0, &d, true);
        assert_eq!(w.tokens(&d), TOKEN_PRIZE, "extension {ty}");
    }
}

#[test]
fn token_matrix_a_mint_with_a_freeze_authority_is_accepted() {
    // Spec 5.6: not an extension; USDC and USDT have one.
    for program in [token_program(), token_2022_program()] {
        let mut data = mint_bytes(&unique(), DECIMALS, &[]);
        data[46..50].copy_from_slice(&1u32.to_le_bytes());
        data[50..82].copy_from_slice(unique().as_ref());
        let mint = Account {
            lamports: 100_000_000,
            data,
            owner: program,
            executable: false,
            rent_epoch: 0,
        };
        let mut w = TokenWorld::prepare(program, mint, 1, 0);
        w.create();
        assert_eq!(w.tokens(&w.vault), TOKEN_PRIZE);
    }
}

// ---------------------------------------------------------------------------
// Required memos on the winner's account (Token-2022 MemoTransfer)
// ---------------------------------------------------------------------------

fn memo_account(w: &TokenWorld, owner: &solana_address::Address) -> Account {
    // ImmutableOwner, as the associated token account program sets, and
    // MemoTransfer with `require_incoming_transfer_memos` set.
    let mut entries = tlv(ext::IMMUTABLE_OWNER);
    entries.extend_from_slice(&ext::MEMO_TRANSFER.to_le_bytes());
    entries.extend_from_slice(&1u16.to_le_bytes());
    entries.push(1);
    token_account(&w.program, &w.mint, owner, 0, &entries)
}

#[test]
fn token_flow_a_winner_who_requires_memos_still_claims_with_their_signature() {
    let mut w = TokenWorld::new(MintKind::Token2022, 2, 1);
    let solver = pk_of(&w, 0);
    let memo_ata = w.ata_of(&solver);
    let acct = memo_account(&w, &solver);
    w.env.put(&memo_ata, acct);
    w.commit(0);
    w.env.set_time(REVEAL_OPENS);
    let kp = Keypair::try_from(&w.solvers[0].to_bytes()[..]).unwrap();
    let ix = w.reveal_ix(0);
    w.env.send_ok(&[ix], &[&kp]);

    // An unsigned claim must pay the associated account, which refuses the
    // transfer for want of a memo: Token-2022's NoMemo error.
    let ix = w.claim_ix(0, &memo_ata, false);
    w.env.send_err(&[ix], &[], 0, custom(TOKEN_2022_NO_MEMO));
    assert_eq!(w.tokens(&w.vault), 2 * TOKEN_PRIZE);
    // An unsigned claim to any other account is refused by the program.
    let other = w.plain_account(&solver, 0);
    let ix = w.claim_ix(0, &other, false);
    w.env.send_err(&[ix], &[], 0, custom(DESTINATION_NOT_OWNED));

    // With their signature the winner names another account of theirs.
    let ix = w.claim_ix(0, &other, true);
    w.env.send_ok(&[ix], &[&kp]);
    assert_eq!(w.tokens(&other), TOKEN_PRIZE);
    assert_eq!(w.tokens(&memo_ata), 0);
    assert_eq!(w.lamports(&w.solvers[0]), SOL);

    // The creator's refund of the unwon prize is unaffected by the winner's
    // setting, and the bounty closes.
    w.env.set_time(RD);
    let ix = w.close_ix(&w.creator_ta);
    w.env.send_ok(&[ix], &[&w.creator]);
    assert_eq!(w.tokens(&w.creator_ta), CREATOR_TOKENS - TOKEN_PRIZE);
    assert!(w.is_closed(&w.vault) && w.is_closed(&w.bounty));
    assert_eq!(w.lamports(&w.creator), 10 * SOL);
}

#[test]
fn token_flow_a_memo_in_the_same_transaction_does_not_let_a_third_party_pay_the_memo_account() {
    // Token-2022 wants the memo directly before the transferring instruction in
    // the same call level; the program's inner transfer does not see a top-level
    // memo. The limitation of the required memo therefore stands.
    let mut w = TokenWorld::new(MintKind::Token2022, 1, 1);
    let solver = pk_of(&w, 0);
    let memo_ata = w.ata_of(&solver);
    let acct = memo_account(&w, &solver);
    w.env.put(&memo_ata, acct);
    w.commit(0);
    w.env.set_time(REVEAL_OPENS);
    let kp = Keypair::try_from(&w.solvers[0].to_bytes()[..]).unwrap();
    let ix = w.reveal_ix(0);
    w.env.send_ok(&[ix], &[&kp]);
    let claim = w.claim_ix(0, &memo_ata, false);
    w.env.send_err(
        &[memo_ix("prize"), claim],
        &[],
        1,
        custom(TOKEN_2022_NO_MEMO),
    );
    assert_eq!(w.tokens(&memo_ata), 0);
    assert_eq!(w.tokens(&w.vault), TOKEN_PRIZE);
}

#[test]
fn token_flow_a_signed_claim_into_an_account_requiring_memos_fails_like_an_unsigned_one() {
    // Spec 6, row 28: an account with required memos receives no payout from
    // this program, signed or not, because the program sends no memo.
    let mut w = TokenWorld::new(MintKind::Token2022, 1, 1);
    let solver = pk_of(&w, 0);
    let kp = Keypair::try_from(&w.solvers[0].to_bytes()[..]).unwrap();
    // The solver's own account, at a non-associated address, requires memos.
    let own = unique();
    let acct = memo_account(&w, &solver);
    w.env.put(&own, acct);
    w.commit(0);
    w.env.set_time(REVEAL_OPENS);
    let ix = w.reveal_ix(0);
    w.env.send_ok(&[ix], &[&kp]);

    let ix = w.claim_ix(0, &own, true);
    w.env.send_err(&[ix], &[&kp], 0, custom(TOKEN_2022_NO_MEMO));
    assert_eq!(w.tokens(&own), 0);
    assert_eq!(w.tokens(&w.vault), TOKEN_PRIZE);

    // Into another account of the winner it succeeds.
    let other = w.plain_account(&solver, 0);
    let ix = w.claim_ix(0, &other, true);
    w.env.send_ok(&[ix], &[&kp]);
    assert_eq!(w.tokens(&other), TOKEN_PRIZE);
    assert_eq!(w.tokens(&w.vault), 0);
}

#[test]
fn token_flow_a_refund_into_an_account_requiring_memos_fails_and_another_account_works() {
    let mut w = TokenWorld::new(MintKind::Token2022, 2, 0);
    let creator = pk(&w.creator);
    let memo_dest = unique();
    let acct = memo_account(&w, &creator);
    w.env.put(&memo_dest, acct);
    w.env.set_time(RD);

    // Nobody won: the whole pool is due back. The memo account refuses it and
    // nothing moves.
    let ix = w.close_ix(&memo_dest);
    w.env
        .send_err(&[ix], &[&w.creator], 0, custom(TOKEN_2022_NO_MEMO));
    assert_eq!(w.tokens(&w.vault), 2 * TOKEN_PRIZE);
    assert_eq!(w.tokens(&memo_dest), 0);
    assert!(!w.is_closed(&w.bounty));
    assert_eq!(w.env.bounty_state(&w.bounty).refunded, 0);

    // Into the creator's other account the refund and the close succeed.
    let ix = w.close_ix(&w.creator_ta);
    w.env.send_ok(&[ix], &[&w.creator]);
    assert_eq!(w.tokens(&w.creator_ta), CREATOR_TOKENS);
    assert!(w.is_closed(&w.vault) && w.is_closed(&w.bounty));
}

// ---------------------------------------------------------------------------
// The mint is closed after the last payout (spec 5.3 close, 5.6)
// ---------------------------------------------------------------------------

/// A mint closed through its close authority: no lamports, no data.
fn close_mint(w: &mut TokenWorld) {
    w.env.put(
        &w.mint,
        Account {
            lamports: 0,
            data: vec![],
            owner: solana_address::Address::default(),
            executable: false,
            rent_epoch: 0,
        },
    );
    assert!(w.is_closed(&w.mint));
}

#[test]
fn token_flow_the_final_close_works_after_the_mint_is_closed() {
    for kind in ACCEPTED {
        let mut w = TokenWorld::new(kind, 1, 1);
        let solver = pk_of(&w, 0);
        let solver_ata = w.create_ata(&solver);
        w.commit(0);
        w.env.set_time(REVEAL_OPENS);
        reveal_and_claim(&mut w, 0, &solver_ata, false);
        assert_eq!(w.tokens(&solver_ata), TOKEN_PRIZE);
        assert_eq!(w.tokens(&w.vault), 0);

        // The vault is empty, so the mint may be closed.
        close_mint(&mut w);
        let vault_rent = w.env.balance(&w.vault);
        let creator_before = w.lamports(&w.creator);
        let tokens_before = w.tokens(&w.creator_ta);
        let ix = w.close_ix(&w.creator_ta);
        w.env.send_ok(&[ix], &[&w.creator]);
        assert!(w.is_closed(&w.vault), "{kind:?}");
        assert!(w.is_closed(&w.bounty), "{kind:?}");
        assert_eq!(
            w.lamports(&w.creator),
            creator_before + w.r + vault_rent,
            "{kind:?}: both rents come back"
        );
        assert_eq!(w.tokens(&w.creator_ta), tokens_before, "{kind:?}");
    }
}

#[test]
fn token_flow_a_close_that_must_transfer_still_reads_the_mint() {
    // With a refund due the transfer needs the mint's decimals. A closed mint
    // makes it fail, and nothing changes.
    for kind in ACCEPTED {
        let mut w = TokenWorld::new(kind, 2, 0);
        w.env.set_time(RD);
        close_mint(&mut w);
        let ix = w.close_ix(&w.creator_ta);
        w.env.send_err(
            &[ix],
            &[&w.creator],
            0,
            InstructionError::InvalidAccountOwner,
        );
        assert_eq!(w.tokens(&w.vault), 2 * TOKEN_PRIZE, "{kind:?}");
        assert!(!w.is_closed(&w.bounty), "{kind:?}");
        assert_eq!(w.env.bounty_state(&w.bounty).refunded, 0, "{kind:?}");
    }
}

#[test]
fn token_flow_a_close_with_a_leftover_balance_still_reads_the_mint() {
    // Everything is paid but a donation sits in the vault: the close must
    // sweep it, which needs the mint's decimals. With the mint gone it fails
    // and nothing changes.
    for kind in ACCEPTED {
        let mut w = TokenWorld::new(kind, 1, 1);
        let solver = pk_of(&w, 0);
        let solver_ata = w.create_ata(&solver);
        let creator = pk(&w.creator);
        let donor = w.plain_account(&creator, 500);
        let ix = transfer_checked_ix(&w.program, &donor, &w.mint, &w.vault, &creator, 500);
        w.env.send_ok(&[ix], &[&w.creator]);
        w.commit(0);
        w.env.set_time(REVEAL_OPENS);
        reveal_and_claim(&mut w, 0, &solver_ata, false);
        assert_eq!(w.tokens(&w.vault), 500);

        close_mint(&mut w);
        let ix = w.close_ix(&w.creator_ta);
        w.env.send_err(
            &[ix],
            &[&w.creator],
            0,
            InstructionError::InvalidAccountOwner,
        );
        assert_eq!(w.tokens(&w.vault), 500, "{kind:?}");
        assert!(!w.is_closed(&w.bounty), "{kind:?}");
    }
}
