//! Attacks of the threat model (spec 6) that involve tokens: rows 10 (fake mint,
//! fake token program), 11, 12, 16, 17, 21 and 26. Each test attempts the attack
//! with real transactions, real token programs and the real Associated Token
//! Account program, asserts the specific error, and asserts that nothing moved.

mod common;

use common::code::*;
use common::token::codes::*;
use common::token::*;
use common::*;
use solana_account::Account;
use solana_address::Address;
use solana_keypair::Keypair;

fn kp(k: &Keypair) -> Keypair {
    Keypair::try_from(&k.to_bytes()[..]).unwrap()
}

/// A world with the bounty created, one solver committed and revealed, ready to
/// claim (N = 2, winner is seq 0).
fn revealed(kind: MintKind) -> TokenWorld {
    let mut w = TokenWorld::new(kind, 2, 1);
    w.commit(0);
    w.env.set_time(REVEAL_OPENS);
    let ix = w.reveal_ix(0);
    let s = kp(&w.solvers[0]);
    w.env.send_ok(&[ix], &[&s]);
    w
}

fn funds_untouched(w: &TokenWorld) {
    assert_eq!(w.tokens(&w.vault), 2 * TOKEN_PRIZE, "vault moved");
    assert_eq!(w.env.bounty_state(&w.bounty).claimed, 0);
}

// ---------------------------------------------------------------------------
// Row 10: fake mint, fake token program
// ---------------------------------------------------------------------------

#[test]
fn attack_row_10_fake_mint_at_creation() {
    // A mint-shaped account owned by an attacker's program, by the System
    // Program, and a wallet.
    for owner in [unique(), system_program()] {
        for kind in ACCEPTED {
            let mut mint = kind.mint_account(&unique());
            mint.owner = owner;
            let mut w = TokenWorld::prepare(kind.program(), mint, 1, 0);
            let ix = w.create_ix();
            let c = kp(&w.creator);
            w.env
                .send_err(&[ix], &[&c], 0, InstructionError::InvalidAccountOwner);
            assert!(w.env.account(&w.bounty).is_none());
            assert_eq!(w.tokens(&w.creator_ta), CREATOR_TOKENS);
        }
    }
}

#[test]
fn attack_row_10_fake_mint_after_creation() {
    // A byte-for-byte copy of the real mint at another address.
    let mut w = revealed(MintKind::Spl);
    let copy = unique();
    let real = w.env.account(&w.mint).unwrap();
    w.env.put(&copy, real);
    let dest = w.plain_account(&pk(&w.solvers[0]), 0);
    let mut ix = w.claim_ix(0, &dest, true);
    ix.accounts[3].pubkey = copy;
    let s = kp(&w.solvers[0]);
    w.env.send_err(&[ix], &[&s], 0, custom(MINT_MISMATCH));
    w.env.set_time(RD);
    let cdest = w.creator_ta;
    let mut ix = w.close_ix(&cdest);
    ix.accounts[2].pubkey = copy;
    let c = kp(&w.creator);
    w.env.send_err(&[ix], &[&c], 0, custom(MINT_MISMATCH));
    funds_untouched(&w);
}

#[test]
fn attack_row_10_fake_token_program_at_creation() {
    // A lookalike: the real token program's code deployed at another address,
    // an unrelated program, and a wallet.
    let mut w = TokenWorld::prepare(token_program(), MintKind::Spl.mint_account(&unique()), 1, 0);
    let lookalike = unique();
    w.env.svm.add_program(lookalike, token_elf()).unwrap();
    for fake in [lookalike, memo_program(), system_program(), unique()] {
        let mut ix = w.create_ix();
        ix.accounts[5].pubkey = fake;
        let c = kp(&w.creator);
        w.env
            .send_err(&[ix], &[&c], 0, custom(UNSUPPORTED_TOKEN_PROGRAM));
    }
    assert!(w.env.account(&w.bounty).is_none());
    assert_eq!(w.tokens(&w.creator_ta), CREATOR_TOKENS);
}

#[test]
fn attack_row_10_fake_token_program_after_creation() {
    let mut w = revealed(MintKind::Spl);
    let lookalike = unique();
    w.env.svm.add_program(lookalike, token_elf()).unwrap();
    let dest = w.plain_account(&pk(&w.solvers[0]), 0);
    let mut ix = w.claim_ix(0, &dest, true);
    ix.accounts[6].pubkey = lookalike;
    let s = kp(&w.solvers[0]);
    w.env
        .send_err(&[ix], &[&s], 0, custom(UNSUPPORTED_TOKEN_PROGRAM));
    w.env.set_time(RD);
    let cdest = w.creator_ta;
    let mut ix = w.close_ix(&cdest);
    ix.accounts[5].pubkey = lookalike;
    let c = kp(&w.creator);
    w.env
        .send_err(&[ix], &[&c], 0, custom(UNSUPPORTED_TOKEN_PROGRAM));
    funds_untouched(&w);
}

#[test]
fn attack_row_10_fake_associated_token_program() {
    let mut w = TokenWorld::prepare(token_program(), MintKind::Spl.mint_account(&unique()), 1, 0);
    let lookalike = unique();
    w.env.svm.add_program(lookalike, ata_elf()).unwrap();
    for fake in [lookalike, unique()] {
        let mut ix = w.create_ix();
        ix.accounts[6].pubkey = fake;
        let c = kp(&w.creator);
        w.env
            .send_err(&[ix], &[&c], 0, InstructionError::IncorrectProgramId);
    }
    assert!(w.env.account(&w.bounty).is_none());
}

// ---------------------------------------------------------------------------
// Row 11: a different token account as the vault
// ---------------------------------------------------------------------------

#[test]
fn attack_row_11_a_different_token_account_as_the_vault() {
    for kind in ACCEPTED {
        let mut w = revealed(kind);
        // An account of the same mint whose authority is the bounty PDA, funded:
        // everything about it looks right except its address.
        let fake = unique();
        w.env.put(
            &fake,
            token_account(&w.program, &w.mint, &w.bounty, 5 * TOKEN_PRIZE, &[]),
        );
        let dest = w.plain_account(&pk(&w.solvers[0]), 0);
        let mut ix = w.claim_ix(0, &dest, true);
        ix.accounts[4].pubkey = fake;
        let s = kp(&w.solvers[0]);
        w.env.send_err(&[ix], &[&s], 0, custom(VAULT_MISMATCH));
        w.env.set_time(RD);
        let cdest = w.creator_ta;
        let mut ix = w.close_ix(&cdest);
        ix.accounts[3].pubkey = fake;
        let c = kp(&w.creator);
        w.env.send_err(&[ix], &[&c], 0, custom(VAULT_MISMATCH));
        assert_eq!(w.tokens(&fake), 5 * TOKEN_PRIZE);
        assert_eq!(w.tokens(&dest), 0);
        funds_untouched(&w);
    }
}

#[test]
fn attack_row_11_a_different_token_account_as_the_vault_at_creation() {
    let mut w = TokenWorld::prepare(token_program(), MintKind::Spl.mint_account(&unique()), 1, 0);
    let mut ix = w.create_ix();
    ix.accounts[4].pubkey = w.creator_ta;
    let c = kp(&w.creator);
    w.env.send_err(&[ix], &[&c], 0, custom(VAULT_MISMATCH));
    let other = ata(&unique(), &token_program(), &w.mint);
    let mut ix = w.create_ix();
    ix.accounts[4].pubkey = other;
    w.env.send_err(&[ix], &[&c], 0, custom(VAULT_MISMATCH));
    assert!(w.env.account(&w.bounty).is_none());
    assert_eq!(w.tokens(&w.creator_ta), CREATOR_TOKENS);
}

// ---------------------------------------------------------------------------
// Row 12: SOL and token instructions on the other kind of bounty
// ---------------------------------------------------------------------------

#[test]
fn attack_row_12_token_instructions_on_a_sol_bounty() {
    let mut w = World::new(1, 1);
    w.commit(0);
    w.env.set_time(REVEAL_OPENS);
    w.env.send_ok(&[w.reveal_ix(0)], &[&w.solvers[0]]);
    // The real token mint and program are present; the bounty is a SOL bounty.
    let mint = unique();
    w.env.put(&mint, MintKind::Spl.mint_account(&unique()));
    let solver = pk(&w.solvers[0]);
    let vault = ata(&w.bounty, &token_program(), &mint);
    let dest = unique();
    let pool = w.bounty_lamports();
    let ix = claim_token_ix(
        &solver,
        true,
        &w.bounty,
        &w.sub(0),
        &mint,
        &vault,
        &dest,
        &token_program(),
    );
    w.env
        .send_err(&[ix], &[&w.solvers[0]], 0, custom(WRONG_ASSET));
    w.env.set_time(RD);
    let ix = close_token_ix(
        &pk(&w.creator),
        &w.bounty,
        &mint,
        &vault,
        &dest,
        &token_program(),
    );
    w.env.send_err(&[ix], &[&w.creator], 0, custom(WRONG_ASSET));
    assert_eq!(w.bounty_lamports(), pool);
}

#[test]
fn attack_row_12_sol_instructions_on_a_token_bounty() {
    for kind in ACCEPTED {
        let mut w = revealed(kind);
        let solver = pk(&w.solvers[0]);
        let sub_before = w.env.account(&w.sub(0)).unwrap();
        let ix = claim_ix(&solver, &w.bounty, &w.sub(0));
        w.env.send_err(&[ix], &[], 0, custom(WRONG_ASSET));
        w.env.set_time(RD);
        let ix = close_bounty_ix(&pk(&w.creator), &w.bounty);
        w.env.send_err(&[ix], &[&w.creator], 0, custom(WRONG_ASSET));
        assert_eq!(w.env.account(&w.sub(0)).unwrap(), sub_before);
        assert_eq!(w.env.balance(&w.bounty), w.r);
        funds_untouched(&w);
    }
}

#[test]
fn attack_row_12_token_instructions_with_the_other_token_program() {
    // A Token-2022 bounty driven with the SPL Token program and the reverse.
    for (kind, other) in [
        (MintKind::Spl, token_2022_program()),
        (MintKind::Token2022, token_program()),
    ] {
        let mut w = revealed(kind);
        let dest = w.plain_account(&pk(&w.solvers[0]), 0);
        let mut ix = w.claim_ix(0, &dest, true);
        ix.accounts[6].pubkey = other;
        let s = kp(&w.solvers[0]);
        w.env.send_err(&[ix], &[&s], 0, custom(WRONG_ASSET));
        funds_untouched(&w);
    }
}

// ---------------------------------------------------------------------------
// Row 16: pre-creating the vault
// ---------------------------------------------------------------------------

#[test]
fn attack_row_16_pre_create_the_vault_with_a_stale_account_extension() {
    // A vault left at the address by an earlier mint, carrying an account
    // extension that would make the escrow unusable: creation is refused and
    // nothing moves. Token-2022 only; SPL Token accounts have no extensions.
    for kind in [MintKind::Token2022, MintKind::Token2022Allowed] {
        for (name, ty) in [
            ("NonTransferableAccount", 13u16),
            ("TransferHookAccount", 15),
            ("PausableAccount", 27),
            ("TransferFeeAmount", 2),
        ] {
            let mut w = TokenWorld::prepare(kind.program(), kind.mint_account(&unique()), 2, 0);
            let mut entries = tlv(ext::IMMUTABLE_OWNER);
            entries.extend(tlv(ty));
            let stale = token_account(&w.program, &w.mint, &w.bounty, 0, &entries);
            w.env.put(&w.vault, stale);
            let creator_before = w.lamports(&w.creator);

            let ix = w.create_ix();
            w.env
                .send_err(&[ix], &[&w.creator], 0, custom(INVALID_VAULT));
            assert!(w.is_closed(&w.bounty), "{kind:?} {name}: no Bounty");
            assert_eq!(w.tokens(&w.creator_ta), CREATOR_TOKENS, "{kind:?} {name}");
            assert_eq!(w.tokens(&w.vault), 0, "{kind:?} {name}");
            assert_eq!(w.lamports(&w.creator), creator_before, "{kind:?} {name}");

            // A hidden entry behind the end of the list is refused the same way.
            let mut hidden = tlv(ext::IMMUTABLE_OWNER);
            hidden.extend_from_slice(&[0, 0, 0, 0, 1]);
            let stale = token_account(&w.program, &w.mint, &w.bounty, 0, &hidden);
            w.env.put(&w.vault, stale);
            let ix = w.create_ix();
            w.env
                .send_err(&[ix], &[&w.creator], 0, custom(INVALID_VAULT));
        }
    }
}

#[test]
fn attack_row_16_pre_create_the_vault_empty_or_holding_tokens() {
    for kind in ACCEPTED {
        for donation in [0u64, 777] {
            let mut w = TokenWorld::prepare(kind.program(), kind.mint_account(&unique()), 2, 0);
            // The attacker creates the bounty's associated token account first,
            // paying its rent, and may put tokens in it.
            let attacker = w.env.wallet(SOL);
            let a = pk(&attacker);
            let bounty = w.bounty;
            let ix = ata_create_ix(&a, &bounty, &w.mint, &w.program);
            w.env.send_ok(&[ix], &[&attacker]);
            let vault_rent = w.env.balance(&w.vault);
            assert!(vault_rent > 0);
            if donation > 0 {
                let source = w.plain_account(&a, donation);
                let ix = transfer_checked_ix(&w.program, &source, &w.mint, &w.vault, &a, donation);
                w.env.send_ok(&[ix], &[&attacker]);
            }
            assert_eq!(w.tokens(&w.vault), donation);

            // Creation is not blocked and deposits on top.
            w.create();
            assert_eq!(w.tokens(&w.vault), donation + 2 * TOKEN_PRIZE, "{kind:?}");
            assert_eq!(
                w.env.balance(&w.vault),
                vault_rent,
                "no second rent deposit"
            );
            assert_eq!(
                w.lamports(&w.creator),
                10 * SOL - w.r,
                "vault rent was the attacker's"
            );
            assert_eq!(w.tokens(&w.creator_ta), CREATOR_TOKENS - 2 * TOKEN_PRIZE);

            // At the end the creator gets the donation too, and the vault rent.
            w.env.set_time(RD);
            let ix = w.close_ix(&w.creator_ta);
            w.env.send_ok(&[ix], &[&w.creator]);
            assert_eq!(w.tokens(&w.creator_ta), CREATOR_TOKENS + donation);
            assert!(w.is_closed(&w.vault) && w.is_closed(&w.bounty));
            assert_eq!(w.lamports(&w.creator), 10 * SOL + vault_rent);
        }
    }
}

// ---------------------------------------------------------------------------
// Row 17: a mint that taxes, hooks, seizes or blocks transfers
// ---------------------------------------------------------------------------

#[test]
fn attack_row_17_mints_that_tax_hook_seize_or_block() {
    let named = [
        ("TransferFeeConfig", ext::TRANSFER_FEE_CONFIG),
        ("TransferHook", ext::TRANSFER_HOOK),
        ("PermanentDelegate", ext::PERMANENT_DELEGATE),
        ("NonTransferable", ext::NON_TRANSFERABLE),
        ("DefaultAccountState", ext::DEFAULT_ACCOUNT_STATE),
        ("Pausable", ext::PAUSABLE),
    ];
    for (name, ty) in named {
        let program = token_2022_program();
        let mut w = TokenWorld::prepare(program, mint_account(&program, &unique(), &tlv(ty)), 2, 0);
        let ix = w.create_ix();
        let c = kp(&w.creator);
        w.env
            .send_err(&[ix], &[&c], 0, custom(UNSUPPORTED_MINT_EXTENSION));
        assert!(w.env.account(&w.bounty).is_none(), "{name}");
        assert!(w.env.account(&w.vault).is_none(), "{name}");
        assert_eq!(w.tokens(&w.creator_ta), CREATOR_TOKENS, "{name}");
        assert_eq!(w.lamports(&w.creator), 10 * SOL, "{name}");
    }
}

#[test]
fn attack_row_17_a_mint_that_turns_hostile_extensions_is_judged_by_presence() {
    // Settings that look harmless do not matter: a transfer fee of zero basis
    // points and a hook with no program are still refused.
    let program = token_2022_program();
    for ty in [ext::TRANSFER_FEE_CONFIG, ext::TRANSFER_HOOK] {
        let mut w = TokenWorld::prepare(program, mint_account(&program, &unique(), &tlv(ty)), 1, 0);
        let ix = w.create_ix();
        let c = kp(&w.creator);
        w.env
            .send_err(&[ix], &[&c], 0, custom(UNSUPPORTED_MINT_EXTENSION));
    }
}

// ---------------------------------------------------------------------------
// Row 21: a malicious front end redirects a payout
// ---------------------------------------------------------------------------

#[test]
fn attack_row_21_redirect_a_prize_or_a_refund() {
    for kind in ACCEPTED {
        let mut w = revealed(kind);
        let thief = unique();
        let loot = w.plain_account(&thief, 0);
        // The solver is tricked into signing a claim that names the thief's
        // account, and a third party sends one without signing.
        for signs in [true, false] {
            let ix = w.claim_ix(0, &loot, signs);
            let s = kp(&w.solvers[0]);
            let signers: Vec<&Keypair> = if signs { vec![&s] } else { vec![] };
            w.env
                .send_err(&[ix], &signers, 0, custom(DESTINATION_NOT_OWNED));
        }
        // The thief's associated account, too.
        let thief_ata = w.ata_of(&thief);
        w.env.put(
            &thief_ata,
            token_account(&w.program, &w.mint, &thief, 0, &[]),
        );
        for signs in [true, false] {
            let ix = w.claim_ix(0, &thief_ata, signs);
            let s = kp(&w.solvers[0]);
            let signers: Vec<&Keypair> = if signs { vec![&s] } else { vec![] };
            w.env
                .send_err(&[ix], &signers, 0, custom(DESTINATION_NOT_OWNED));
        }
        // The creator's refund.
        w.env.set_time(RD);
        let ix = w.close_ix(&loot);
        let c = kp(&w.creator);
        w.env
            .send_err(&[ix], &[&c], 0, custom(DESTINATION_NOT_OWNED));
        assert_eq!(w.tokens(&loot), 0);
        assert_eq!(w.tokens(&thief_ata), 0);
        funds_untouched(&w);
    }
}

// ---------------------------------------------------------------------------
// Row 26: someone else's claim into an account the solver does not watch
// ---------------------------------------------------------------------------

#[test]
fn attack_row_26_a_third_party_claim_into_an_account_the_solver_does_not_watch() {
    for kind in ACCEPTED {
        let mut w = revealed(kind);
        let solver = pk(&w.solvers[0]);
        // An account that is the solver's, but not the associated one.
        let unwatched = w.plain_account(&solver, 0);
        let ix = w.claim_ix(0, &unwatched, false);
        w.env.send_err(&[ix], &[], 0, custom(DESTINATION_NOT_OWNED));
        // The attacker's own associated account.
        let attacker = w.env.wallet(SOL);
        let a = pk(&attacker);
        let attacker_ata = w.create_ata(&a);
        let ix = w.claim_ix(0, &attacker_ata, false);
        w.env.send_err(&[ix], &[], 0, custom(DESTINATION_NOT_OWNED));
        assert_eq!(w.tokens(&unwatched) + w.tokens(&attacker_ata), 0);
        funds_untouched(&w);

        // The solver's associated account is paid.
        let ata_s = w.create_ata(&solver);
        let ix = w.claim_ix(0, &ata_s, false);
        w.env.send_ok(&[ix], &[]);
        assert_eq!(w.tokens(&ata_s), TOKEN_PRIZE);
        assert_eq!(w.lamports(&w.solvers[0]), SOL);
    }
}

#[allow(dead_code)]
fn _unused(_: Account, _: Address) {}

#[test]
fn attack_row_28_a_winner_makes_their_associated_account_unpayable_by_others() {
    // On SPL Token the owner of the associated account is changed to someone
    // else. Nobody can pay it, so an unsigned claim fails; the winner's own
    // signature to another account works, and the refund is unaffected. (The
    // Token-2022 required-memo variant is in token_flows.rs.)
    for kind in ACCEPTED {
        let mut w = TokenWorld::new(kind, 2, 1);
        let solver = pk(&w.solvers[0]);
        let ata = w.create_ata(&solver);
        let mut acct = w.env.account(&ata).unwrap();
        acct.data[32..64].copy_from_slice(unique().as_ref());
        w.env.put(&ata, acct);
        w.commit(0);
        w.env.set_time(REVEAL_OPENS);
        let ix = w.reveal_ix(0);
        let s = kp(&w.solvers[0]);
        w.env.send_ok(&[ix], &[&s]);

        let ix = w.claim_ix(0, &ata, false);
        w.env.send_err(&[ix], &[], 0, custom(DESTINATION_NOT_OWNED));
        assert_eq!(w.tokens(&w.vault), 2 * TOKEN_PRIZE, "{kind:?}");

        let other = w.plain_account(&solver, 0);
        let ix = w.claim_ix(0, &other, true);
        w.env.send_ok(&[ix], &[&s]);
        assert_eq!(w.tokens(&other), TOKEN_PRIZE, "{kind:?}");

        // The refund of the unwon prize and the final close are unaffected.
        w.env.set_time(RD);
        let ix = w.close_ix(&w.creator_ta);
        w.env.send_ok(&[ix], &[&w.creator]);
        assert_eq!(
            w.tokens(&w.creator_ta),
            CREATOR_TOKENS - TOKEN_PRIZE,
            "{kind:?}"
        );
        assert!(w.is_closed(&w.vault) && w.is_closed(&w.bounty), "{kind:?}");
    }
}
