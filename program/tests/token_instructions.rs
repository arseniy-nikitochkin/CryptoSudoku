//! Mollusk tests for `create_bounty_token`, `claim_token` and
//! `close_bounty_token`, written from `docs/spec.md` 5.3, 5.6 and 6. The real
//! SPL Token, Token-2022 and Associated Token Account programs run underneath;
//! mints and token accounts are written by hand. Every check has one test that
//! violates only that check and asserts the specific error, except where the
//! token program or the Associated Token Account program refuses the same input
//! with the same error (noted at the test).
//!
//! `DepositMismatch` (6012) has no test: it is defence in depth, and no input
//! of the accepted mint kinds makes the vault grow by anything but the amount
//! sent.

mod common;

use common::code::*;
use common::token::codes::*;
use common::token::*;
use common::*;
use solana_account::Account;
use solana_address::Address;

const T_REVEAL: i64 = REVEAL_OPENS + 10;

fn expected_bounty(fx: &TokFx, args: &CreateArgs) -> BountyState {
    let mut b = args.expected(&fx.creator, SLOT);
    b.asset = fx.kind.asset();
    b.mint = fx.mint;
    b.vault = fx.vault;
    b
}

// ===========================================================================
// create_bounty_token
// ===========================================================================

#[test]
fn create_token_success_for_each_accepted_mint() {
    for kind in ACCEPTED {
        let fx = TokFx::new(kind);
        let args = fx.create_args(3);
        let (case, source) = fx.create_case(&args);
        let res = case.run(&mollusk_tokens());
        assert_ok(&res);

        // The Bounty: exact bytes, only its rent deposit in lamports.
        let bounty = fx.bounty.address();
        assert_eq!(
            data_of(&res, &bounty),
            &expected_bounty(&fx, &args).bytes()[..]
        );
        assert_eq!(lamports_of(&res, &bounty), rent(BOUNTY_LEN));
        assert_eq!(res.get_account(&bounty).unwrap().owner, program_id());

        // The vault: the Bounty's associated token account, holding the total.
        let vault = res.get_account(&fx.vault).unwrap();
        assert_eq!(vault.owner, fx.token_program, "{kind:?}");
        assert_eq!(owner_field(vault), bounty);
        assert_eq!(&vault.data[0..32], fx.mint.as_ref());
        assert_eq!(amount_of(vault), 3 * TOKEN_PRIZE);
        assert_eq!(vault.lamports, rent(vault.data.len()));
        // The creator paid the bounty rent and the vault rent, and 3 prizes.
        assert_eq!(
            lamports_of(&res, &fx.creator),
            100_000_000_000 - rent(BOUNTY_LEN) - vault.lamports
        );
        assert_eq!(
            amount_of(res.get_account(&source).unwrap()),
            CREATOR_TOKENS - 3 * TOKEN_PRIZE
        );
    }
}

#[test]
fn create_token_accepts_a_source_that_holds_exactly_the_total() {
    let fx = TokFx::new(MintKind::Spl);
    let args = fx.create_args(2);
    let (mut case, source) = fx.create_case(&args);
    case.account_mut(&source).data[64..72].copy_from_slice(&(2 * TOKEN_PRIZE).to_le_bytes());
    let res = case.run(&mollusk_tokens());
    assert_ok(&res);
    assert_eq!(amount_of(res.get_account(&source).unwrap()), 0);
}

#[test]
fn create_token_with_a_source_one_short_of_the_total_fails() {
    let fx = TokFx::new(MintKind::Spl);
    let args = fx.create_args(2);
    let (mut case, source) = fx.create_case(&args);
    case.account_mut(&source).data[64..72].copy_from_slice(&(2 * TOKEN_PRIZE - 1).to_le_bytes());
    assert_custom(&case.run(&mollusk_tokens()), TOKEN_INSUFFICIENT_FUNDS);
}

#[test]
fn create_token_with_a_source_of_another_mint_fails() {
    let fx = TokFx::new(MintKind::Spl);
    let (case, source) = fx.create_case(&fx.create_args(1));
    let other = token_account(
        &token_program(),
        &unique(),
        &fx.creator,
        CREATOR_TOKENS,
        &[],
    );
    let res = case.replace(3, other).run(&mollusk_tokens());
    let _ = source;
    assert_custom(&res, TOKEN_MINT_MISMATCH);
}

#[test]
fn create_token_with_a_source_not_owned_by_the_creator_fails() {
    for kind in ACCEPTED {
        let fx = TokFx::new(kind);
        let (case, _) = fx.create_case(&fx.create_args(1));
        let theirs = fx.ta(&unique(), CREATOR_TOKENS);
        let res = case.replace(3, theirs).run(&mollusk_tokens());
        assert_custom(&res, TOKEN_OWNER_MISMATCH);
    }
}

#[test]
fn create_token_with_the_source_passed_as_the_vault_fails() {
    // The creator's token account is never the vault.
    let fx = TokFx::new(MintKind::Spl);
    let (case, _) = fx.create_case(&fx.create_args(1));
    let case = case.put(3, fx.vault, wallet(0));
    assert_custom(&case.run(&mollusk_tokens()), DUPLICATE_ACCOUNTS);
}

#[test]
fn create_token_with_a_wrong_token_program_fails() {
    let fx = TokFx::new(MintKind::Spl);
    let (case, _) = fx.create_case(&fx.create_args(1));
    let case = case.put(5, unique(), wallet(1));
    assert_custom(&case.run(&mollusk_tokens()), UNSUPPORTED_TOKEN_PROGRAM);
    // The System Program and the ATA program are not token programs either.
    for other in [system_program(), ata_program()] {
        let (case, _) = fx.create_case(&fx.create_args(1));
        let acct = case.account(&other).clone();
        let case = case.put(5, other, acct);
        assert_custom(&case.run(&mollusk_tokens()), UNSUPPORTED_TOKEN_PROGRAM);
    }
}

#[test]
fn create_token_with_the_other_token_program_than_the_mints_fails() {
    // An SPL Token mint presented with Token-2022 and the reverse: the mint is
    // not owned by the token program passed in.
    for kind in [MintKind::Spl, MintKind::Token2022] {
        let fx = TokFx::new(kind);
        let (mut case, _) = fx.create_case(&fx.create_args(1));
        let other = if kind == MintKind::Spl {
            token_2022_program()
        } else {
            token_program()
        };
        case.ix.accounts[5].pubkey = other;
        assert_err(
            &case.run(&mollusk_tokens()),
            InstructionError::InvalidAccountOwner,
        );
    }
}

#[test]
fn create_token_with_a_wrong_associated_token_program_fails() {
    let fx = TokFx::new(MintKind::Spl);
    let (case, _) = fx.create_case(&fx.create_args(1));
    let case = case.put(6, unique(), wallet(1));
    assert_err(
        &case.run(&mollusk_tokens()),
        InstructionError::IncorrectProgramId,
    );
}

#[test]
fn create_token_with_a_wrong_system_program_fails() {
    let fx = TokFx::new(MintKind::Spl);
    let (case, _) = fx.create_case(&fx.create_args(1));
    let case = case.put(7, unique(), wallet(1));
    assert_err(
        &case.run(&mollusk_tokens()),
        InstructionError::IncorrectProgramId,
    );
}

#[test]
fn create_token_with_a_mint_not_owned_by_the_token_program_fails() {
    for kind in ACCEPTED {
        for owner in [
            unique(),
            system_program(),
            token_program(),
            token_2022_program(),
        ] {
            if owner == kind.program() {
                continue;
            }
            let fx = TokFx::new(kind);
            let (mut case, _) = fx.create_case(&fx.create_args(1));
            case.account_mut(&fx.mint).owner = owner;
            assert_err(
                &case.run(&mollusk_tokens()),
                InstructionError::InvalidAccountOwner,
            );
        }
    }
}

fn create_with_mint_data(
    kind: MintKind,
    edit: impl FnOnce(&mut Vec<u8>),
) -> mollusk_svm::result::InstructionResult {
    let fx = TokFx::new(kind);
    let (mut case, _) = fx.create_case(&fx.create_args(1));
    edit(&mut case.account_mut(&fx.mint).data);
    case.run(&mollusk_tokens())
}

#[test]
fn create_token_with_an_spl_mint_of_the_wrong_length_fails() {
    for len in [0usize, 81, 83, 165, 166, 355] {
        let res = create_with_mint_data(MintKind::Spl, |d| d.resize(len, 0));
        assert_err(&res, InstructionError::InvalidAccountData);
    }
}

#[test]
fn create_token_with_a_token_account_in_place_of_a_mint_fails() {
    let fx = TokFx::new(MintKind::Spl);
    let (mut case, _) = fx.create_case(&fx.create_args(1));
    *case.account_mut(&fx.mint) = fx.ta(&unique(), 0);
    assert_err(
        &case.run(&mollusk_tokens()),
        InstructionError::InvalidAccountData,
    );
}

#[test]
fn create_token_with_a_token_2022_mint_of_the_wrong_layout_fails() {
    // Longer than the base but not longer than a token account: no room for the
    // account-type byte.
    for len in [83usize, 100, 165] {
        let res = create_with_mint_data(MintKind::Token2022, |d| d.resize(len, 0));
        assert_err(&res, InstructionError::InvalidAccountData);
    }
    // A multisig-sized account.
    let res = create_with_mint_data(MintKind::Token2022, |d| d.resize(355, 0));
    assert_err(&res, InstructionError::InvalidAccountData);
    // The same length with a mint's type byte in place: still a multisig size.
    let res = create_with_mint_data(MintKind::Token2022, |d| {
        d.resize(355, 0);
        d[165] = 1;
    });
    assert_err(&res, InstructionError::InvalidAccountData);
    // Account-type byte says "token account" (2), or is zero.
    for t in [0u8, 2, 3] {
        let res = create_with_mint_data(MintKind::Token2022Allowed, |d| d[165] = t);
        assert_err(&res, InstructionError::InvalidAccountData);
    }
    // Padding between the base mint and the type byte must be zero.
    let res = create_with_mint_data(MintKind::Token2022Allowed, |d| d[100] = 1);
    assert_err(&res, InstructionError::InvalidAccountData);
}

#[test]
fn create_token_accepts_a_token_2022_mint_with_an_empty_extension_list() {
    // 166 bytes: padded to 165, the type byte, and no entries.
    let res = create_with_mint_data(MintKind::Token2022, |d| {
        d.resize(165, 0);
        d.push(1);
    });
    assert_ok(&res);
}

#[test]
fn create_token_with_an_uninitialized_mint_fails() {
    for kind in ACCEPTED {
        let res = create_with_mint_data(kind, |d| d[45] = 0);
        assert_err(&res, InstructionError::UninitializedAccount);
    }
    let res = create_with_mint_data(MintKind::Spl, |d| d[45] = 2);
    assert_err(&res, InstructionError::InvalidAccountData);
}

fn create_with_extensions(entries: &[u8]) -> mollusk_svm::result::InstructionResult {
    let fx = TokFx::new(MintKind::Token2022);
    let (mut case, _) = fx.create_case(&fx.create_args(1));
    *case.account_mut(&fx.mint) = mint_account(&token_2022_program(), &unique(), entries);
    case.run(&mollusk_tokens())
}

#[test]
fn create_token_with_each_rejected_extension_fails() {
    for (name, ty) in ext::REJECTED {
        let res = create_with_extensions(&tlv(ty));
        assert_eq!(
            res.raw_result,
            Err(custom(UNSUPPORTED_MINT_EXTENSION)),
            "{name} (type {ty})"
        );
    }
}

#[test]
fn create_token_rejects_every_extension_type_outside_the_allowlist() {
    // Presence alone decides: any type from 1 to 200 and the maximum that is not
    // one of the nine allowed ones is rejected, known or not.
    let mut types: Vec<u16> = (1..=200).collect();
    types.extend([1000, 0x7FFF, 0x8000, u16::MAX]);
    for ty in types {
        let res = create_with_extensions(&tlv(ty));
        if ext::ALLOWED.contains(&ty) {
            assert_ok(&res);
        } else {
            assert_eq!(
                res.raw_result,
                Err(custom(UNSUPPORTED_MINT_EXTENSION)),
                "type {ty}"
            );
        }
    }
}

#[test]
fn create_token_reads_the_extension_list_to_its_end() {
    // An allowed entry followed by a rejected one, in both orders.
    let mut a = tlv(ext::METADATA_POINTER);
    a.extend(tlv(ext::TRANSFER_HOOK));
    assert_custom(&create_with_extensions(&a), UNSUPPORTED_MINT_EXTENSION);
    let mut b = tlv(ext::TRANSFER_FEE_CONFIG);
    b.extend(tlv(ext::METADATA_POINTER));
    assert_custom(&create_with_extensions(&b), UNSUPPORTED_MINT_EXTENSION);
    // The last of many allowed entries followed by a rejected one.
    let mut c: Vec<u8> = ext::ALLOWED.iter().flat_map(|t| tlv(*t)).collect();
    c.extend(tlv(ext::PERMANENT_DELEGATE));
    assert_custom(&create_with_extensions(&c), UNSUPPORTED_MINT_EXTENSION);
}

#[test]
fn create_token_rejects_a_rejected_extension_hidden_behind_the_end_marker() {
    // An end marker (type 0) followed by non-zero bytes: nothing may hide there.
    let mut hidden = tlv(ext::METADATA_POINTER);
    hidden.extend_from_slice(&[0, 0, 0, 0]);
    hidden.extend(tlv(ext::TRANSFER_HOOK));
    assert_custom(&create_with_extensions(&hidden), UNSUPPORTED_MINT_EXTENSION);
    // The same with zero padding after the end marker is fine.
    let mut padded = tlv(ext::METADATA_POINTER);
    padded.extend_from_slice(&[0; 40]);
    assert_ok(&create_with_extensions(&padded));
}

#[test]
fn create_token_rejects_a_malformed_extension_list() {
    // An allowed entry whose declared length runs past the account.
    let mut e = ext::METADATA_POINTER.to_le_bytes().to_vec();
    e.extend_from_slice(&500u16.to_le_bytes());
    e.extend_from_slice(&[0; 10]);
    assert_custom(&create_with_extensions(&e), UNSUPPORTED_MINT_EXTENSION);
    // A header cut after the type.
    let mut e = tlv(ext::MINT_CLOSE_AUTHORITY);
    e.extend_from_slice(&ext::METADATA_POINTER.to_le_bytes());
    e.push(1);
    assert_custom(&create_with_extensions(&e), UNSUPPORTED_MINT_EXTENSION);
    // A single trailing non-zero byte.
    let mut e = tlv(ext::MINT_CLOSE_AUTHORITY);
    e.push(7);
    assert_custom(&create_with_extensions(&e), UNSUPPORTED_MINT_EXTENSION);
}

#[test]
fn create_token_judges_an_extension_by_presence_not_settings() {
    // A zero transfer fee and an unset hook program are still rejected.
    let mut zero_fee = ext::TRANSFER_FEE_CONFIG.to_le_bytes().to_vec();
    zero_fee.extend_from_slice(&108u16.to_le_bytes());
    zero_fee.extend_from_slice(&[0; 108]);
    assert_custom(
        &create_with_extensions(&zero_fee),
        UNSUPPORTED_MINT_EXTENSION,
    );
    let mut no_hook = ext::TRANSFER_HOOK.to_le_bytes().to_vec();
    no_hook.extend_from_slice(&64u16.to_le_bytes());
    no_hook.extend_from_slice(&[0; 64]);
    assert_custom(
        &create_with_extensions(&no_hook),
        UNSUPPORTED_MINT_EXTENSION,
    );
}

#[test]
fn create_token_with_a_wrong_vault_fails() {
    let fx = TokFx::new(MintKind::Spl);
    let bounty = fx.bounty.address();
    let wrong = [
        unique(),
        // Right wallet and mint, other token program.
        ata(&bounty, &token_2022_program(), &fx.mint),
        // Right mint and program, other wallet.
        ata(&fx.creator, &token_program(), &fx.mint),
        // Right wallet and program, other mint.
        ata(&bounty, &token_program(), &unique()),
    ];
    for v in wrong {
        let (case, _) = fx.create_case(&fx.create_args(1));
        let case = case.put(4, v, wallet(0));
        assert_custom(&case.run(&mollusk_tokens()), VAULT_MISMATCH);
    }
}

#[test]
fn create_token_over_a_vault_created_beforehand_succeeds() {
    // Threat row 16: pre-creating the vault, empty or holding tokens, does not
    // block creation. The deposit adds to what is there.
    for kind in ACCEPTED {
        for pre in [0u64, 777] {
            let fx = TokFx::new(kind);
            let args = fx.create_args(2);
            let (case, _) = fx.create_case(&args);
            let case = case.replace(4, fx.vault_acct(pre).1);
            let res = case.run(&mollusk_tokens());
            assert_ok(&res);
            assert_eq!(
                amount_of(res.get_account(&fx.vault).unwrap()),
                pre + 2 * TOKEN_PRIZE,
                "{kind:?} pre {pre}"
            );
            assert_eq!(
                data_of(&res, &fx.bounty.address()),
                &expected_bounty(&fx, &args).bytes()[..]
            );
        }
    }
}

// ---- InvalidVault (spec 5.6): a vault found at its address must look fresh ----

const T22_KINDS: [MintKind; 2] = [MintKind::Token2022, MintKind::Token2022Allowed];

/// The Bounty's token account at the vault address holding `amount`, with
/// `extensions` as its TLV bytes (empty: the 165-byte base layout).
fn vault_with(fx: &TokFx, amount: u64, extensions: &[u8]) -> Account {
    token_account(
        &fx.token_program,
        &fx.mint,
        &fx.bounty.address(),
        amount,
        extensions,
    )
}

fn create_with_vault(fx: &TokFx, vault: Account) -> mollusk_svm::result::InstructionResult {
    let args = fx.create_args(2);
    let (case, _) = fx.create_case(&args);
    case.replace(4, vault).run(&mollusk_tokens())
}

/// Account extensions of Token-2022 token accounts, other than ImmutableOwner.
const STALE_ACCOUNT_EXTENSIONS: [(&str, u16); 6] = [
    ("TransferFeeAmount", 2),
    ("NonTransferableAccount", 13),
    ("TransferHookAccount", 15),
    ("PausableAccount", 27),
    ("MemoTransfer", ext::MEMO_TRANSFER),
    ("CpiGuard", 11),
];

#[test]
fn create_token_over_a_vault_with_a_stale_account_extension_fails() {
    for kind in T22_KINDS {
        let fx = TokFx::new(kind);
        for (name, ty) in STALE_ACCOUNT_EXTENSIONS {
            let res = create_with_vault(&fx, vault_with(&fx, 0, &tlv(ty)));
            assert_custom_msg(&res, INVALID_VAULT, &format!("{kind:?} {name}"));
            // Next to the ImmutableOwner the associated account has, too.
            let mut both = tlv(ext::IMMUTABLE_OWNER);
            both.extend(tlv(ty));
            let res = create_with_vault(&fx, vault_with(&fx, 0, &both));
            assert_custom_msg(
                &res,
                INVALID_VAULT,
                &format!("{kind:?} ImmutableOwner + {name}"),
            );
        }
    }
}

#[test]
fn create_token_over_a_vault_with_a_hidden_entry_after_its_list_fails() {
    for kind in T22_KINDS {
        let fx = TokFx::new(kind);
        // ImmutableOwner, the end marker (type 0), then a non-zero byte.
        let mut hidden = tlv(ext::IMMUTABLE_OWNER);
        hidden.extend_from_slice(&[0, 0, 0, 0, 1]);
        let res = create_with_vault(&fx, vault_with(&fx, 0, &hidden));
        assert_custom_msg(&res, INVALID_VAULT, &format!("{kind:?} after the marker"));
        // A hidden NonTransferableAccount entry behind the end marker.
        let mut hidden = tlv(ext::IMMUTABLE_OWNER);
        hidden.extend_from_slice(&[0, 0]);
        hidden.extend(tlv(13));
        let res = create_with_vault(&fx, vault_with(&fx, 0, &hidden));
        assert_custom_msg(&res, INVALID_VAULT, &format!("{kind:?} hidden entry"));
        // One stray byte where no entry header fits.
        let mut stray = tlv(ext::IMMUTABLE_OWNER);
        stray.push(1);
        let res = create_with_vault(&fx, vault_with(&fx, 0, &stray));
        assert_custom_msg(&res, INVALID_VAULT, &format!("{kind:?} stray byte"));
    }
}

#[test]
fn create_token_over_a_vault_with_a_malformed_extension_list_fails() {
    for kind in T22_KINDS {
        let fx = TokFx::new(kind);
        // ImmutableOwner whose declared length runs past the account.
        let mut long = ext::IMMUTABLE_OWNER.to_le_bytes().to_vec();
        long.extend_from_slice(&200u16.to_le_bytes());
        let res = create_with_vault(&fx, vault_with(&fx, 0, &long));
        assert_custom_msg(&res, INVALID_VAULT, &format!("{kind:?} overlong entry"));
        // A header cut short: a type with no length.
        let mut cut = tlv(ext::IMMUTABLE_OWNER);
        cut.extend_from_slice(&ext::IMMUTABLE_OWNER.to_le_bytes());
        let res = create_with_vault(&fx, vault_with(&fx, 0, &cut));
        assert_custom_msg(&res, INVALID_VAULT, &format!("{kind:?} cut header"));
    }
}

#[test]
fn create_token_over_a_vault_whose_account_type_byte_is_not_a_token_account_fails() {
    for kind in T22_KINDS {
        let fx = TokFx::new(kind);
        let mut vault = vault_with(&fx, 0, &tlv(ext::IMMUTABLE_OWNER));
        vault.data[165] = 1; // the type byte of a mint
        let res = create_with_vault(&fx, vault);
        // The idempotent create of the associated token account program
        // already refuses it, before the program's own check is reached.
        assert_eq!(
            res.raw_result,
            Err(InstructionError::IllegalOwner),
            "{kind:?}"
        );
    }
}

#[test]
fn create_token_over_a_spl_vault_longer_than_the_base_layout_fails() {
    let fx = TokFx::new(MintKind::Spl);
    let mut vault = vault_with(&fx, 0, &[]);
    vault.data.push(0);
    let res = create_with_vault(&fx, vault);
    // Refused by the associated token account program's idempotent create.
    assert_eq!(res.raw_result, Err(InstructionError::IllegalOwner));
}

#[test]
fn create_token_over_a_fresh_looking_vault_succeeds() {
    // 165 bytes under either program; under Token-2022 also the layout the
    // associated token account program makes, with ImmutableOwner alone.
    for kind in ACCEPTED {
        let fx = TokFx::new(kind);
        let res = create_with_vault(&fx, vault_with(&fx, 0, &[]));
        assert_ok(&res);
        assert_eq!(
            amount_of(res.get_account(&fx.vault).unwrap()),
            2 * TOKEN_PRIZE
        );
    }
    for kind in T22_KINDS {
        let fx = TokFx::new(kind);
        let res = create_with_vault(&fx, vault_with(&fx, 5, &tlv(ext::IMMUTABLE_OWNER)));
        assert_ok(&res);
        assert_eq!(
            amount_of(res.get_account(&fx.vault).unwrap()),
            5 + 2 * TOKEN_PRIZE,
            "{kind:?}"
        );
    }
}

#[test]
fn create_token_makes_a_vault_that_passes_its_own_check() {
    // The vault the program creates itself has the ImmutableOwner layout under
    // Token-2022 and the base layout under SPL Token.
    for kind in ACCEPTED {
        let fx = TokFx::new(kind);
        let (case, _) = fx.create_case(&fx.create_args(1));
        let res = case.run(&mollusk_tokens());
        assert_ok(&res);
        let len = res.get_account(&fx.vault).unwrap().data.len();
        assert_eq!(
            len,
            if kind == MintKind::Spl { 165 } else { 170 },
            "{kind:?}"
        );
    }
}

#[test]
fn create_token_over_lamports_already_at_the_bounty_address_succeeds() {
    let fx = TokFx::new(MintKind::Spl);
    let args = fx.create_args(1);
    let (mut case, _) = fx.create_case(&args);
    case.account_mut(&fx.bounty.address()).lamports = rent(0);
    assert_ok(&case.run(&mollusk_tokens()));
}

#[test]
fn create_token_with_a_read_only_account_fails() {
    // creator, bounty, source, vault.
    for idx in [0usize, 1, 3, 4] {
        let fx = TokFx::new(MintKind::Spl);
        let (case, _) = fx.create_case(&fx.create_args(1));
        let res = case.writable(idx, false).run(&mollusk_tokens());
        assert_custom(&res, ACCOUNT_NOT_WRITABLE);
    }
}

#[test]
fn create_token_without_the_creator_signature_fails() {
    let fx = TokFx::new(MintKind::Spl);
    let (case, _) = fx.create_case(&fx.create_args(1));
    let res = case.signer(0, false).run(&mollusk_tokens());
    assert_err(&res, InstructionError::MissingRequiredSignature);
}

#[test]
fn create_token_at_a_pda_for_another_id_fails() {
    let fx = TokFx::new(MintKind::Spl);
    let (case, _) = fx.create_case(&fx.create_args(1));
    let other = bounty_pda(&fx.creator, 77).0;
    let case = case.put(1, other, wallet(0));
    assert_err(&case.run(&mollusk_tokens()), InstructionError::InvalidSeeds);
}

#[test]
fn create_token_over_a_live_bounty_fails() {
    let fx = TokFx::new(MintKind::Spl);
    let (case, _) = fx.create_case(&fx.create_args(1));
    let case = case.replace(1, fx.bounty.account());
    assert_err(
        &case.run(&mollusk_tokens()),
        InstructionError::AccountAlreadyInitialized,
    );
}

#[test]
fn create_token_with_the_common_argument_checks_failing_fails_first() {
    let cases: Vec<(CreateArgs, u32)> = vec![
        (
            CreateArgs {
                mode: 2,
                ..CreateArgs::new(1)
            },
            UNSUPPORTED_MODE,
        ),
        // Mode 1 is known, and the default build has no scheme for it.
        (
            CreateArgs {
                mode: 1,
                commit_deadline: 0,
                ..CreateArgs::new(1)
            },
            UNSUPPORTED_SCHEME,
        ),
        (
            CreateArgs {
                scheme: 1,
                ..CreateArgs::new(1)
            },
            UNSUPPORTED_MODE,
        ),
        (
            CreateArgs {
                max_winners: 0,
                ..CreateArgs::new(1)
            },
            INVALID_WINNER_COUNT,
        ),
        (
            CreateArgs {
                prize: 0,
                ..CreateArgs::new(1)
            },
            INVALID_PRIZE,
        ),
        (
            CreateArgs {
                prize: u64::MAX,
                max_winners: 2,
                ..CreateArgs::new(1)
            },
            AMOUNT_OVERFLOW,
        ),
        (
            CreateArgs {
                commit_deadline: NOW,
                ..CreateArgs::new(1)
            },
            INVALID_SCHEDULE,
        ),
        (
            CreateArgs {
                box_side: 7,
                ..CreateArgs::new(1)
            },
            INVALID_BOARD,
        ),
        (
            CreateArgs {
                cells: vec![9; 16],
                ..CreateArgs::new(1)
            },
            INVALID_GIVENS,
        ),
    ];
    for (args, code) in cases {
        let fx = TokFx::new(MintKind::Spl);
        let (case, _) = fx.create_case(&args);
        assert_custom(&case.run(&mollusk_tokens()), code);
    }
}

#[test]
fn create_token_with_too_few_accounts_fails() {
    let fx = TokFx::new(MintKind::Spl);
    let (mut case, _) = fx.create_case(&fx.create_args(1));
    case.ix.accounts.pop();
    assert_err(&case.run(&mollusk_tokens()), not_enough_account_keys());
}

// ===========================================================================
// claim_token
// ===========================================================================

/// N = 2, one winner (seq 0) Verified, vault holding both prizes.
fn claim_fx(kind: MintKind) -> (TokFx, SubState) {
    let mut fx = TokFx::new(kind);
    fx.bounty.max_winners = 2;
    fx.bounty.winners = vec![0];
    let sub = fx.committed(0).verified();
    (fx, sub)
}

const VAULT_FULL: u64 = 2 * TOKEN_PRIZE;

fn claim_run(case: &Case) -> mollusk_svm::result::InstructionResult {
    case.run(&mollusk_tokens_at(T_REVEAL))
}

fn assert_paid(
    res: &mollusk_svm::result::InstructionResult,
    fx: &TokFx,
    sub: &SubState,
    dest: &Address,
    before: u64,
) {
    assert_ok(res);
    assert_eq!(
        amount_of(res.get_account(dest).unwrap()),
        before + TOKEN_PRIZE
    );
    assert_eq!(
        amount_of(res.get_account(&fx.vault).unwrap()),
        VAULT_FULL - TOKEN_PRIZE
    );
    assert_closed(res, &sub.address());
    assert_eq!(
        lamports_of(res, &fx.solver),
        1_000_000 + rent(SUBMISSION_LEN)
    );
    let mut expected = fx.bounty.clone();
    expected.claimed = 1;
    assert_eq!(data_of(res, &fx.bounty.address()), &expected.bytes()[..]);
    assert_eq!(lamports_of(res, &fx.bounty.address()), rent(BOUNTY_LEN));
}

#[test]
fn claim_token_success_signed_to_any_account_of_the_solver() {
    for kind in ACCEPTED {
        let (fx, sub) = claim_fx(kind);
        let dest = (unique(), fx.ta(&fx.solver, 5));
        let addr = dest.0;
        let res = claim_run(&fx.claim_case(&sub, VAULT_FULL, dest, true));
        assert_paid(&res, &fx, &sub, &addr, 5);
    }
}

#[test]
fn claim_token_success_unsigned_to_the_solvers_associated_account() {
    for kind in ACCEPTED {
        let (fx, sub) = claim_fx(kind);
        let dest = fx.solver_ata(0);
        let addr = dest.0;
        let res = claim_run(&fx.claim_case(&sub, VAULT_FULL, dest, false));
        assert_paid(&res, &fx, &sub, &addr, 0);
    }
}

#[test]
fn claim_token_success_signed_to_the_associated_account() {
    let (fx, sub) = claim_fx(MintKind::Spl);
    let dest = fx.solver_ata(9);
    let addr = dest.0;
    let res = claim_run(&fx.claim_case(&sub, VAULT_FULL, dest, true));
    assert_paid(&res, &fx, &sub, &addr, 9);
}

#[test]
fn claim_token_unsigned_to_an_account_that_is_not_the_associated_one_fails() {
    // Threat row 26: the destination belongs to the solver but is not the one
    // the solver watches.
    for kind in ACCEPTED {
        let (fx, sub) = claim_fx(kind);
        let dest = (unique(), fx.ta(&fx.solver, 0));
        let res = claim_run(&fx.claim_case(&sub, VAULT_FULL, dest, false));
        assert_custom(&res, DESTINATION_NOT_OWNED);
    }
}

#[test]
fn claim_token_unsigned_to_the_associated_account_of_another_token_program_fails() {
    let (fx, sub) = claim_fx(MintKind::Spl);
    let wrong = ata(&fx.solver, &token_2022_program(), &fx.mint);
    let res = claim_run(&fx.claim_case(&sub, VAULT_FULL, (wrong, fx.ta(&fx.solver, 0)), false));
    assert_custom(&res, DESTINATION_NOT_OWNED);
}

#[test]
fn claim_token_to_an_account_of_someone_else_fails() {
    for signed in [true, false] {
        for kind in ACCEPTED {
            let (fx, sub) = claim_fx(kind);
            let thief = unique();
            // Their own associated account, and an arbitrary one.
            for addr in [ata(&thief, &fx.token_program, &fx.mint), unique()] {
                let dest = (addr, fx.ta(&thief, 0));
                let res = claim_run(&fx.claim_case(&sub, VAULT_FULL, dest, signed));
                assert_custom(&res, DESTINATION_NOT_OWNED);
            }
        }
    }
}

#[test]
fn claim_token_to_the_solvers_ata_address_holding_an_account_of_someone_else_fails() {
    // The address is the solver's ATA but the account's authority field is not.
    let (fx, sub) = claim_fx(MintKind::Spl);
    let (addr, _) = fx.solver_ata(0);
    let dest = (addr, fx.ta(&unique(), 0));
    for signed in [true, false] {
        let res = claim_run(&fx.claim_case(&sub, VAULT_FULL, dest.clone(), signed));
        assert_custom(&res, DESTINATION_NOT_OWNED);
    }
}

#[test]
fn claim_token_with_the_vault_as_the_destination_fails() {
    for signed in [true, false] {
        let (fx, sub) = claim_fx(MintKind::Spl);
        let case = fx
            .claim_case(&sub, VAULT_FULL, (unique(), fx.ta(&fx.solver, 0)), signed)
            .put(5, fx.vault, fx.vault_acct(VAULT_FULL).1);
        assert_custom(&claim_run(&case), DUPLICATE_ACCOUNTS);
    }
}

#[test]
fn claim_token_with_a_destination_not_owned_by_the_token_program_fails() {
    for owner in [
        system_program(),
        unique(),
        program_id(),
        token_2022_program(),
    ] {
        let (fx, sub) = claim_fx(MintKind::Spl);
        let mut acct = fx.ta(&fx.solver, 0);
        acct.owner = owner;
        let res = claim_run(&fx.claim_case(&sub, VAULT_FULL, (unique(), acct), true));
        assert_err(&res, InstructionError::InvalidAccountOwner);
    }
}

#[test]
fn claim_token_with_a_destination_of_the_wrong_layout_fails() {
    let (fx, sub) = claim_fx(MintKind::Spl);
    for len in [0usize, 100, 164, 166, 82] {
        let mut acct = fx.ta(&fx.solver, 0);
        acct.data.resize(len, 0);
        let res = claim_run(&fx.claim_case(&sub, VAULT_FULL, (unique(), acct), true));
        assert_err(&res, InstructionError::InvalidAccountData);
    }
    // Token-2022: a mint (type byte 1) where an account is expected, a multisig
    // length, and a base-length mint (82 bytes).
    let (fx, sub) = claim_fx(MintKind::Token2022);
    let mut mint = fx.ta(&fx.solver, 0);
    mint.data.push(1);
    let res = claim_run(&fx.claim_case(&sub, VAULT_FULL, (unique(), mint), true));
    assert_err(&res, InstructionError::InvalidAccountData);
    let mut multisig = fx.ta(&fx.solver, 0);
    multisig.data.resize(355, 0);
    multisig.data[165] = 2; // the type byte of a token account
    let res = claim_run(&fx.claim_case(&sub, VAULT_FULL, (unique(), multisig), true));
    assert_err(&res, InstructionError::InvalidAccountData);
}

#[test]
fn claim_token_with_an_uninitialized_destination_fails() {
    let (fx, sub) = claim_fx(MintKind::Spl);
    let mut acct = fx.ta(&fx.solver, 0);
    acct.data[108] = 0;
    let res = claim_run(&fx.claim_case(&sub, VAULT_FULL, (unique(), acct), true));
    assert_err(&res, InstructionError::UninitializedAccount);
}

#[test]
fn claim_token_with_a_destination_of_another_mint_fails() {
    // The authority is the solver, but the account holds another mint:
    // TransferChecked refuses.
    for kind in ACCEPTED {
        let (fx, sub) = claim_fx(kind);
        let acct = token_account(&fx.token_program, &unique(), &fx.solver, 0, &[]);
        let res = claim_run(&fx.claim_case(&sub, VAULT_FULL, (unique(), acct), true));
        assert_custom(&res, TOKEN_MINT_MISMATCH);
    }
}

#[test]
fn claim_token_with_a_mint_other_than_the_bounties_fails() {
    let (fx, sub) = claim_fx(MintKind::Spl);
    let dest = fx.solver_ata(0);
    let fake = unique();
    let case =
        fx.claim_case(&sub, VAULT_FULL, dest, true)
            .put(3, fake, fx.kind.mint_account(&unique()));
    assert_custom(&claim_run(&case), MINT_MISMATCH);
}

#[test]
fn claim_token_with_a_mint_not_owned_by_the_token_program_fails() {
    let (fx, sub) = claim_fx(MintKind::Spl);
    for owner in [unique(), system_program(), token_2022_program()] {
        let mut case = fx.claim_case(&sub, VAULT_FULL, fx.solver_ata(0), true);
        case.account_mut(&fx.mint).owner = owner;
        assert_err(&claim_run(&case), InstructionError::InvalidAccountOwner);
    }
}

#[test]
fn claim_token_with_a_mint_of_the_wrong_layout_fails() {
    let (fx, sub) = claim_fx(MintKind::Spl);
    for len in [0usize, 81, 83, 165] {
        let mut case = fx.claim_case(&sub, VAULT_FULL, fx.solver_ata(0), true);
        case.account_mut(&fx.mint).data.resize(len, 0);
        assert_err(&claim_run(&case), InstructionError::InvalidAccountData);
    }
}

#[test]
fn claim_token_with_a_vault_other_than_the_bounties_fails() {
    let (fx, sub) = claim_fx(MintKind::Spl);
    let other = unique();
    let case = fx.claim_case(&sub, VAULT_FULL, fx.solver_ata(0), true).put(
        4,
        other,
        fx.vault_acct(VAULT_FULL).1,
    );
    assert_custom(&claim_run(&case), VAULT_MISMATCH);
}

#[test]
fn claim_token_with_a_wrong_token_program_fails() {
    for other in [unique(), system_program(), ata_program()] {
        let (fx, sub) = claim_fx(MintKind::Spl);
        let case = fx.claim_case(&sub, VAULT_FULL, fx.solver_ata(0), true);
        let acct = if other != system_program() && other != ata_program() {
            wallet(1)
        } else {
            case.account(&other).clone()
        };
        let case = case.put(6, other, acct);
        assert_custom(&claim_run(&case), UNSUPPORTED_TOKEN_PROGRAM);
    }
}

#[test]
fn claim_token_with_the_other_token_program_than_the_bounties_fails() {
    for kind in [MintKind::Spl, MintKind::Token2022] {
        let (fx, sub) = claim_fx(kind);
        let mut case = fx.claim_case(&sub, VAULT_FULL, fx.solver_ata(0), true);
        case.ix.accounts[6].pubkey = if kind == MintKind::Spl {
            token_2022_program()
        } else {
            token_program()
        };
        assert_custom(&claim_run(&case), WRONG_ASSET);
    }
}

#[test]
fn claim_token_on_a_sol_bounty_fails() {
    let (mut fx, sub) = claim_fx(MintKind::Spl);
    fx.bounty.asset = 0;
    let case = fx.claim_case(&sub, VAULT_FULL, fx.solver_ata(0), true);
    assert_custom(&claim_run(&case), WRONG_ASSET);
}

#[test]
fn claim_token_with_a_read_only_account_fails() {
    // solver, bounty, submission, vault, destination.
    for idx in [0usize, 1, 2, 4, 5] {
        let (fx, sub) = claim_fx(MintKind::Spl);
        let case = fx
            .claim_case(&sub, VAULT_FULL, fx.solver_ata(0), true)
            .writable(idx, false);
        assert_custom(&claim_run(&case), ACCOUNT_NOT_WRITABLE);
    }
}

#[test]
fn claim_token_on_a_bounty_in_another_mode_fails() {
    for mode in [1u8, 2, 255] {
        let (mut fx, sub) = claim_fx(MintKind::Spl);
        fx.bounty.mode = mode;
        let case = fx.claim_case(&sub, VAULT_FULL, fx.solver_ata(0), true);
        assert_custom(&claim_run(&case), UNSUPPORTED_MODE);
    }
}

#[test]
fn claim_token_with_instruction_data_fails() {
    let (fx, sub) = claim_fx(MintKind::Spl);
    let case = fx
        .claim_case(&sub, VAULT_FULL, fx.solver_ata(0), true)
        .data(vec![5u8, 0]);
    assert_err(&claim_run(&case), InstructionError::InvalidInstructionData);
}

#[test]
fn claim_token_shares_the_claim_checks_of_the_sol_variant() {
    // Unrevealed, stale, not a winner, and a late winner before the deadline.
    let (fx, sub) = claim_fx(MintKind::Spl);
    let run = |sub: &SubState, fx: &TokFx, t: i64| {
        fx.claim_case(sub, VAULT_FULL, fx.solver_ata(0), true)
            .run(&mollusk_tokens_at(t))
    };
    assert_custom(&run(&fx.committed(0), &fx, T_REVEAL), NOT_VERIFIED);
    let mut stale = sub.clone();
    stale.bounty_created_slot += 1;
    assert_custom(&run(&stale, &fx, T_REVEAL), STALE_SUBMISSION);
    assert_custom(
        &run(&fx.committed(1).verified(), &fx, T_REVEAL),
        NOT_A_WINNER,
    );
    let mut late = fx.clone();
    late.bounty.max_winners = 1;
    late.bounty.winners = vec![5];
    let late_sub = late.committed(5).verified();
    assert_custom(&run(&late_sub, &late, RD - 1), CLAIM_NOT_OPEN);
    assert_ok(&run(&late_sub, &late, RD));
}

#[test]
fn claim_token_with_a_vault_short_of_the_prize_fails() {
    let (fx, sub) = claim_fx(MintKind::Spl);
    let case = fx.claim_case(&sub, TOKEN_PRIZE - 1, fx.solver_ata(0), true);
    assert_custom(&claim_run(&case), TOKEN_INSUFFICIENT_FUNDS);
}

#[test]
fn claim_token_takes_the_solver_seed_from_the_payee_account() {
    let (fx, sub) = claim_fx(MintKind::Spl);
    let thief = unique();
    let dest = (ata(&thief, &fx.token_program, &fx.mint), fx.ta(&thief, 0));
    let case = fx
        .claim_case(&sub, VAULT_FULL, dest, false)
        .put(0, thief, wallet(1_000_000));
    assert_err(&claim_run(&case), InstructionError::InvalidSeeds);
}

#[test]
fn claim_token_with_a_closed_submission_fails() {
    let (fx, sub) = claim_fx(MintKind::Spl);
    let case = fx
        .claim_case(&sub, VAULT_FULL, fx.solver_ata(0), true)
        .replace(2, wallet(0));
    assert_err(&claim_run(&case), InstructionError::InvalidAccountOwner);
}

// ===========================================================================
// close_bounty_token
// ===========================================================================

/// N = 3 bounty with `winners` and `claimed`, vault holding `vault_amount`.
fn close_fx(kind: MintKind, winners: Vec<u32>, claimed: u8, refunded: bool) -> TokFx {
    let mut fx = TokFx::new(kind);
    fx.bounty.max_winners = 3;
    fx.bounty.winners = winners;
    fx.bounty.claimed = claimed;
    fx.bounty.refunded = u8::from(refunded);
    fx
}

fn close_run(case: &Case, t: i64) -> mollusk_svm::result::InstructionResult {
    case.run(&mollusk_tokens_at(t))
}

#[test]
fn close_token_with_no_winner_returns_every_token_and_both_rents() {
    for kind in ACCEPTED {
        let fx = close_fx(kind, vec![], 0, false);
        let dest = fx.creator_dest(10);
        let addr = dest.0;
        let case = fx.close_case(3 * TOKEN_PRIZE, dest);
        let vault_rent = case.account(&fx.vault).lamports;
        let res = close_run(&case, RD);
        assert_ok(&res);
        assert_eq!(
            amount_of(res.get_account(&addr).unwrap()),
            10 + 3 * TOKEN_PRIZE
        );
        assert_eq!(
            res.get_account(&fx.vault).map_or(0, |a| a.lamports),
            0,
            "vault closed"
        );
        assert_closed(&res, &fx.bounty.address());
        // The creator gets the bounty's rent and the vault's rent.
        assert_eq!(
            lamports_of(&res, &fx.creator),
            1_000_000 + rent(BOUNTY_LEN) + vault_rent
        );
    }
}

#[test]
fn close_token_refunds_only_unwon_prizes_while_winners_are_unpaid() {
    for kind in ACCEPTED {
        let fx = close_fx(kind, vec![4, 6], 0, false);
        let dest = fx.creator_dest(0);
        let addr = dest.0;
        let res = close_run(&fx.close_case(3 * TOKEN_PRIZE, dest), RD);
        assert_ok(&res);
        assert_eq!(amount_of(res.get_account(&addr).unwrap()), TOKEN_PRIZE);
        assert_eq!(
            amount_of(res.get_account(&fx.vault).unwrap()),
            2 * TOKEN_PRIZE
        );
        let mut expected = fx.bounty.clone();
        expected.refunded = 1;
        assert_eq!(data_of(&res, &fx.bounty.address()), &expected.bytes()[..]);
        assert_eq!(lamports_of(&res, &fx.bounty.address()), rent(BOUNTY_LEN));
        assert_eq!(lamports_of(&res, &fx.creator), 1_000_000, "no lamports yet");
    }
}

#[test]
fn close_token_when_every_prize_is_paid_closes_before_the_deadline_without_a_transfer() {
    // claimed == max_winners: vault is empty, the zero transfer is skipped.
    for kind in ACCEPTED {
        let fx = close_fx(kind, vec![0, 1, 2], 3, false);
        let dest = fx.creator_dest(42);
        let addr = dest.0;
        let case = fx.close_case(0, dest);
        let res = close_run(&case, T_REVEAL);
        assert_ok(&res);
        assert_eq!(amount_of(res.get_account(&addr).unwrap()), 42);
        assert_closed(&res, &fx.bounty.address());
        assert_eq!(res.get_account(&fx.vault).map_or(0, |a| a.lamports), 0);
    }
}

#[test]
fn close_token_sweeps_what_is_left_after_the_refund() {
    // The vault holds 500 more than the pool (a donation). The refund takes the
    // unwon prizes, then the balance is read again and the rest is swept.
    let fx = close_fx(MintKind::Spl, vec![0], 1, false);
    let dest = fx.creator_dest(0);
    let addr = dest.0;
    let res = close_run(&fx.close_case(2 * TOKEN_PRIZE + 500, dest), RD);
    assert_ok(&res);
    assert_eq!(
        amount_of(res.get_account(&addr).unwrap()),
        2 * TOKEN_PRIZE + 500
    );
    assert_eq!(res.get_account(&fx.vault).map_or(0, |a| a.lamports), 0);
    assert_closed(&res, &fx.bounty.address());
}

#[test]
fn close_token_does_not_refund_twice() {
    // Threat row 24. Refund taken, a winner still unpaid: nothing moves.
    let fx = close_fx(MintKind::Spl, vec![4], 0, true);
    let dest = fx.creator_dest(0);
    let addr = dest.0;
    let case = fx.close_case(TOKEN_PRIZE, dest);
    let res = close_run(&case, RD);
    assert_ok(&res);
    assert_eq!(amount_of(res.get_account(&addr).unwrap()), 0);
    assert_eq!(amount_of(res.get_account(&fx.vault).unwrap()), TOKEN_PRIZE);
    assert_eq!(data_of(&res, &fx.bounty.address()), &fx.bounty.bytes()[..]);
}

#[test]
fn close_token_after_the_last_winner_is_paid_returns_only_what_remains() {
    let fx = close_fx(MintKind::Spl, vec![4], 1, true);
    let dest = fx.creator_dest(0);
    let addr = dest.0;
    let res = close_run(&fx.close_case(0, dest), RD);
    assert_ok(&res);
    assert_eq!(amount_of(res.get_account(&addr).unwrap()), 0);
    assert_closed(&res, &fx.bounty.address());
}

#[test]
fn close_token_before_the_deadline_with_unpaid_prizes_fails() {
    for claimed in [0u8, 1, 2] {
        let fx = close_fx(MintKind::Spl, vec![0, 1, 2], claimed, false);
        let case = fx.close_case(TOKEN_PRIZE, fx.creator_dest(0));
        assert_custom(&close_run(&case, T_REVEAL), CLOSE_NOT_ALLOWED);
        assert_custom(&close_run(&case, RD - 1), CLOSE_NOT_ALLOWED);
        assert_ok(&close_run(&case, RD));
    }
}

#[test]
fn close_token_by_someone_other_than_the_creator_fails() {
    let fx = close_fx(MintKind::Spl, vec![], 0, false);
    let attacker = unique();
    let case = fx
        .close_case(3 * TOKEN_PRIZE, (unique(), fx.ta(&attacker, 0)))
        .put(0, attacker, wallet(1_000_000));
    assert_err(&close_run(&case, RD), InstructionError::IncorrectAuthority);
}

#[test]
fn close_token_without_the_creator_signature_fails() {
    let fx = close_fx(MintKind::Spl, vec![], 0, false);
    let case = fx
        .close_case(3 * TOKEN_PRIZE, fx.creator_dest(0))
        .signer(0, false);
    assert_err(
        &close_run(&case, RD),
        InstructionError::MissingRequiredSignature,
    );
}

#[test]
fn close_token_with_a_read_only_account_fails() {
    // creator, bounty, vault, destination.
    for idx in [0usize, 1, 3, 4] {
        let fx = close_fx(MintKind::Spl, vec![], 0, false);
        let case = fx
            .close_case(3 * TOKEN_PRIZE, fx.creator_dest(0))
            .writable(idx, false);
        assert_custom(&close_run(&case, RD), ACCOUNT_NOT_WRITABLE);
    }
}

#[test]
fn close_token_to_an_account_not_owned_by_the_creator_fails() {
    // Threat row 21: a refund goes only to an account whose authority is the
    // creator.
    for kind in ACCEPTED {
        let fx = close_fx(kind, vec![], 0, false);
        let dest = (unique(), fx.ta(&unique(), 0));
        assert_custom(
            &close_run(&fx.close_case(3 * TOKEN_PRIZE, dest), RD),
            DESTINATION_NOT_OWNED,
        );
    }
}

#[test]
fn close_token_with_the_vault_as_the_destination_fails() {
    let fx = close_fx(MintKind::Spl, vec![], 0, false);
    let case = fx.close_case(3 * TOKEN_PRIZE, fx.creator_dest(0)).put(
        4,
        fx.vault,
        fx.vault_acct(3 * TOKEN_PRIZE).1,
    );
    assert_custom(&close_run(&case, RD), DUPLICATE_ACCOUNTS);
}

#[test]
fn close_token_with_a_destination_of_the_wrong_owner_or_layout_fails() {
    let fx = close_fx(MintKind::Spl, vec![], 0, false);
    for owner in [system_program(), unique(), token_2022_program()] {
        let mut acct = fx.ta(&fx.creator, 0);
        acct.owner = owner;
        let case = fx.close_case(3 * TOKEN_PRIZE, (unique(), acct));
        assert_err(&close_run(&case, RD), InstructionError::InvalidAccountOwner);
    }
    for len in [0usize, 100, 166] {
        let mut acct = fx.ta(&fx.creator, 0);
        acct.data.resize(len, 0);
        let case = fx.close_case(3 * TOKEN_PRIZE, (unique(), acct));
        assert_err(&close_run(&case, RD), InstructionError::InvalidAccountData);
    }
    let mut acct = fx.ta(&fx.creator, 0);
    acct.data[108] = 0;
    let case = fx.close_case(3 * TOKEN_PRIZE, (unique(), acct));
    assert_err(
        &close_run(&case, RD),
        InstructionError::UninitializedAccount,
    );
}

#[test]
fn close_token_with_a_destination_of_another_mint_fails() {
    let fx = close_fx(MintKind::Spl, vec![], 0, false);
    let acct = token_account(&fx.token_program, &unique(), &fx.creator, 0, &[]);
    let case = fx.close_case(3 * TOKEN_PRIZE, (unique(), acct));
    assert_custom(&close_run(&case, RD), TOKEN_MINT_MISMATCH);
}

#[test]
fn close_token_with_a_mint_other_than_the_bounties_fails() {
    let fx = close_fx(MintKind::Spl, vec![], 0, false);
    let case = fx.close_case(3 * TOKEN_PRIZE, fx.creator_dest(0)).put(
        2,
        unique(),
        fx.kind.mint_account(&unique()),
    );
    assert_custom(&close_run(&case, RD), MINT_MISMATCH);
}

#[test]
fn close_token_with_a_mint_not_owned_by_the_token_program_fails() {
    let fx = close_fx(MintKind::Spl, vec![], 0, false);
    let mut case = fx.close_case(3 * TOKEN_PRIZE, fx.creator_dest(0));
    case.account_mut(&fx.mint).owner = unique();
    assert_err(&close_run(&case, RD), InstructionError::InvalidAccountOwner);
}

#[test]
fn close_token_with_a_vault_other_than_the_bounties_fails() {
    let fx = close_fx(MintKind::Spl, vec![], 0, false);
    let case = fx.close_case(3 * TOKEN_PRIZE, fx.creator_dest(0)).put(
        3,
        unique(),
        fx.vault_acct(3 * TOKEN_PRIZE).1,
    );
    assert_custom(&close_run(&case, RD), VAULT_MISMATCH);
}

#[test]
fn close_token_with_a_wrong_token_program_fails() {
    let fx = close_fx(MintKind::Spl, vec![], 0, false);
    let case = fx
        .close_case(3 * TOKEN_PRIZE, fx.creator_dest(0))
        .put(5, unique(), wallet(1));
    assert_custom(&close_run(&case, RD), UNSUPPORTED_TOKEN_PROGRAM);
}

#[test]
fn close_token_with_the_other_token_program_than_the_bounties_fails() {
    for kind in [MintKind::Spl, MintKind::Token2022] {
        let fx = close_fx(kind, vec![], 0, false);
        let mut case = fx.close_case(3 * TOKEN_PRIZE, fx.creator_dest(0));
        case.ix.accounts[5].pubkey = if kind == MintKind::Spl {
            token_2022_program()
        } else {
            token_program()
        };
        assert_custom(&close_run(&case, RD), WRONG_ASSET);
    }
}

// ---- The creator token account is read only when a transfer is made ----
// (spec 5.3 close, 5.6 "Destination accounts"). Its address is never the
// vault's, always.

/// Every winner paid, the refund done: only a leftover balance can move.
fn paid_out_fx(kind: MintKind) -> TokFx {
    close_fx(kind, vec![0], 1, true)
}

#[test]
fn close_token_sweeping_a_leftover_balance_checks_the_creator_token_account() {
    for kind in ACCEPTED {
        let fx = paid_out_fx(kind);
        // Someone else's token account.
        let other = (unique(), fx.ta(&unique(), 0));
        let res = close_run(&fx.close_case(500, other), RD);
        assert_custom_msg(&res, DESTINATION_NOT_OWNED, &format!("{kind:?}"));
        // The vault itself.
        let case = fx.close_case(500, fx.vault_acct(500));
        let res = close_run(&case, RD);
        assert_custom_msg(&res, DUPLICATE_ACCOUNTS, &format!("{kind:?}"));
        // The creator's own account takes the leftover, and everything closes.
        let dest = fx.creator_dest(7);
        let addr = dest.0;
        let res = close_run(&fx.close_case(500, dest), RD);
        assert_ok(&res);
        assert_eq!(amount_of(res.get_account(&addr).unwrap()), 507, "{kind:?}");
    }
}

#[test]
fn close_token_with_nothing_to_transfer_still_refuses_the_vault_as_the_creator_account() {
    for kind in ACCEPTED {
        let fx = paid_out_fx(kind);
        let case = fx.close_case(0, fx.vault_acct(0));
        let res = close_run(&case, RD);
        assert_custom_msg(&res, DUPLICATE_ACCOUNTS, &format!("{kind:?}"));
    }
}

#[test]
fn close_token_with_nothing_to_transfer_succeeds_with_the_creator_account_and_the_mint_gone() {
    // The creator closed their token account and the issuer closed the mint, so
    // no associated token account can be made. The close names the closed
    // account and returns both rents.
    for kind in ACCEPTED {
        let fx = paid_out_fx(kind);
        let gone = unique();
        let case = fx.close_case(0, (gone, wallet(0))).replace(2, wallet(0));
        let vault_rent = case.account(&fx.vault).lamports;
        let creator_before = case.account(&fx.creator).lamports;
        let res = close_run(&case, RD);
        assert_ok(&res);
        assert_eq!(
            res.get_account(&fx.vault).map_or(0, |a| a.lamports),
            0,
            "{kind:?}: vault closed"
        );
        assert_eq!(
            res.get_account(&fx.bounty.address())
                .map_or(0, |a| a.lamports),
            0,
            "{kind:?}: bounty closed"
        );
        assert_eq!(
            lamports_of(&res, &fx.creator),
            creator_before + rent(BOUNTY_LEN) + vault_rent,
            "{kind:?}"
        );
        assert_eq!(res.get_account(&gone).map_or(0, |a| a.lamports), 0);
    }
}

#[test]
fn close_token_with_nothing_to_transfer_ignores_someone_elses_token_account() {
    for kind in ACCEPTED {
        let fx = paid_out_fx(kind);
        let other = (unique(), fx.ta(&unique(), 42));
        let addr = other.0;
        let before = other.1.clone();
        let case = fx.close_case(0, other);
        let vault_rent = case.account(&fx.vault).lamports;
        let creator_before = case.account(&fx.creator).lamports;
        let res = close_run(&case, RD);
        assert_ok(&res);
        // Nothing reaches that account.
        assert_eq!(res.get_account(&addr).unwrap(), &before, "{kind:?}");
        assert_eq!(
            lamports_of(&res, &fx.creator),
            creator_before + rent(BOUNTY_LEN) + vault_rent,
            "{kind:?}"
        );
        assert_eq!(res.get_account(&fx.vault).map_or(0, |a| a.lamports), 0);
    }
}

#[test]
fn close_token_on_a_bounty_in_another_mode_fails() {
    for mode in [2u8, 3, 255] {
        let mut fx = close_fx(MintKind::Spl, vec![], 0, false);
        fx.bounty.mode = mode;
        let case = fx.close_case(3 * TOKEN_PRIZE, fx.creator_dest(0));
        assert_custom(&close_run(&case, RD), UNSUPPORTED_MODE);
    }
}

#[test]
fn close_token_on_a_sol_bounty_fails() {
    let mut fx = close_fx(MintKind::Spl, vec![], 0, false);
    fx.bounty.asset = 0;
    let case = fx.close_case(3 * TOKEN_PRIZE, fx.creator_dest(0));
    assert_custom(&close_run(&case, RD), WRONG_ASSET);
}

#[test]
fn close_token_with_an_unknown_bounty_account_fails() {
    // Owner, discriminator, version and size of the Bounty are checked here too.
    let fx = close_fx(MintKind::Spl, vec![], 0, false);
    let addr = fx.bounty.address();
    let mk = || fx.close_case(3 * TOKEN_PRIZE, fx.creator_dest(0));
    let mut c = mk();
    c.account_mut(&addr).owner = unique();
    assert_err(&close_run(&c, RD), InstructionError::InvalidAccountOwner);
    let mut c = mk();
    c.account_mut(&addr).data[0] = 2;
    assert_err(&close_run(&c, RD), InstructionError::InvalidAccountData);
    let mut c = mk();
    c.account_mut(&addr).data[1] = 2;
    assert_custom(&close_run(&c, RD), UNSUPPORTED_VERSION);
    for len in [535usize, 537] {
        let mut c = mk();
        c.account_mut(&addr).data.resize(len, 0);
        assert_custom(&close_run(&c, RD), INVALID_ACCOUNT_SIZE);
    }
}

#[test]
fn close_token_with_instruction_data_fails() {
    let fx = close_fx(MintKind::Spl, vec![], 0, false);
    let case = fx
        .close_case(3 * TOKEN_PRIZE, fx.creator_dest(0))
        .data(vec![7u8, 0]);
    assert_err(
        &close_run(&case, RD),
        InstructionError::InvalidInstructionData,
    );
}

#[allow(dead_code)]
fn _types(_: Account) {}
