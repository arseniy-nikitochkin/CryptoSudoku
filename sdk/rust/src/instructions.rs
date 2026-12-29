//! Instruction builders in task terms (spec 7.2 "Task terms"). Each validates its input, reads what
//! it needs from the chain, derives every address and returns the program's instructions with the
//! compute limit for them. Nothing is signed or sent.

use solana_address::Address;
use solana_instruction::Instruction;
use sudoku_bounty_client::instructions::CommitInstructionArgs;
use sudoku_bounty_client::instructions::{
    ClaimSol, ClaimToken, CloseBountySol, CloseBountyToken, CloseSubmission, Commit,
    CreateBountySol, CreateBountySolInstructionArgs, CreateBountyToken,
    CreateBountyTokenInstructionArgs, Reveal, RevealInstructionArgs,
};

use crate::accounts::{derive_bounty, derive_submission, token_program_of, MODE_COMMIT_REVEAL};
use crate::admission::{refundable, unpaid_winners};
use crate::assets::{
    assert_accepted, assert_can_receive, associated_for, interpret_token_account, read_mint,
    source_error, token_kind, token_variant, vault_error,
};
use crate::error::{
    Error, MintReason, Result, TokenAccountReason, TokenAccountRole, UnsupportedMint,
};
use crate::fees::{compute_unit_limit, Part, TokenVariant, Work};
use crate::landing::Prepared;
use crate::mints::TokenKind;
use crate::prize::check_winners;
use crate::programs::{create_associated_token_idempotent, ASSOCIATED_TOKEN, SYSTEM};
use crate::retry::Call;
use crate::transport::Commitment;
use crate::types::{
    AssetDescription, AssetKind, BountyAccount, CreateBounty, Deadlines, Prize, SubmissionAccount,
};

fn invalid_input(field: &'static str, message: &str) -> Error {
    Error::InvalidInput {
        field,
        message: message.to_owned(),
    }
}

fn work(parts: Vec<Part>) -> Work {
    Work {
        parts,
        ..Work::default()
    }
}

/// The compute variant of a token program and a mint with `extensions` extensions.
fn mint_variant(kind: TokenKind, extensions: usize) -> TokenVariant {
    match (kind, extensions) {
        (TokenKind::Spl, _) => TokenVariant::Spl,
        (TokenKind::Token2022, 0) => TokenVariant::Token2022,
        (TokenKind::Token2022, _) => TokenVariant::Token2022Extensions,
    }
}

/// A random `u64` for a bounty `id`.
pub(crate) fn random_id() -> Result<u64> {
    let mut bytes = [0u8; 8];
    getrandom::fill(&mut bytes)
        .map_err(|_| invalid_input("id", "the system has no source of randomness for an id"))?;
    Ok(u64::from_le_bytes(bytes))
}

/// The prize per winner of a create, checked.
pub(crate) fn validate_create(input: &CreateBounty) -> Result<(Option<Address>, u64)> {
    input.board.check_givens()?;
    check_winners(input.winners)?;
    let (mint, per_winner) = match input.prize {
        Prize::Sol { per_winner } => (None, per_winner),
        Prize::Token { mint, per_winner } => (Some(mint), per_winner),
    };
    if per_winner == 0 {
        return Err(invalid_input(
            "prize",
            "The prize per winner must be above zero.",
        ));
    }
    if per_winner.checked_mul(u64::from(input.winners)).is_none() {
        return Err(invalid_input("prize", "The total prize overflows a u64."));
    }
    Ok((mint, per_winner))
}

/// What building a create gives.
pub(crate) struct CreatePlan {
    pub prepared: Prepared,
    pub bounty: Address,
    pub deadlines: Deadlines,
    pub mint: Option<AssetDescription>,
}

/// Builds `create_bounty_sol` or `create_bounty_token` for one signature. Reads the chain's clock at
/// confirmed commitment to resolve a relative schedule (spec 7.2 "Schedule"), and for a token the
/// mint and the creator's token account, which must be able to pay.
pub(crate) fn build_create(
    call: &Call,
    input: &CreateBounty,
    creator: &Address,
    id: u64,
) -> Result<CreatePlan> {
    let (mint, per_winner) = validate_create(input)?;
    let now = call.clock(Commitment::Confirmed)?.now;
    let deadlines = input.schedule.resolve(now)?;
    let (bounty, bounty_bump) = derive_bounty(creator, id);
    let board = &input.board;
    let givens = board.cells().iter().filter(|c| **c != 0).count();
    let (box_side, max_winners, prize_per_winner) = (board.box_side(), input.winners, per_winner);
    // Commit-reveal, with no proof scheme (spec 5.3).
    let (mode, schemes) = (MODE_COMMIT_REVEAL, 0u16);
    let cells = board.cells().to_vec();
    let Some(mint) = mint else {
        let instruction = CreateBountySol {
            creator: *creator,
            bounty,
            system_program: SYSTEM,
        }
        .instruction(CreateBountySolInstructionArgs {
            id,
            box_side,
            max_winners,
            mode,
            schemes,
            prize_per_winner,
            commit_deadline: deadlines.commit_deadline,
            reveal_deadline: deadlines.reveal_deadline,
            cells,
        });
        let mut work = work(vec![Part::CreateSol { box_side, givens }]);
        work.search_bumps = vec![bounty_bump];
        return Ok(CreatePlan {
            prepared: Prepared {
                instructions: vec![instruction],
                compute_units: compute_unit_limit(&work),
            },
            bounty,
            deadlines,
            mint: None,
        });
    };
    let read = read_mint(call, &mint, Commitment::Confirmed)?;
    assert_accepted(&read)?;
    let asset = read.description.kind;
    let kind = token_kind(asset).ok_or_else(|| invalid_input("prize", "not a token"))?;
    let Some((vault, vault_bump)) = associated_for(&bounty, &mint, asset) else {
        return Err(invalid_input("prize", "not a token"));
    };
    let (source, _) = associated_for(creator, &mint, asset)
        .ok_or_else(|| invalid_input("prize", "not a token"))?;
    let source_read = call.accounts(&[source], Commitment::Confirmed, None)?;
    let Some(account) = interpret_token_account(
        source_read.value.first().and_then(Option::as_ref),
        &source,
        kind,
        TokenAccountRole::Source,
    )?
    else {
        return Err(source_error(
            &source,
            TokenAccountReason::Missing,
            format!("The creator has no token account for {mint}, so there is nothing to deposit."),
        ));
    };
    let total = u128::from(per_winner) * u128::from(input.winners);
    if account.cpi_guard {
        return Err(source_error(
            &source,
            TokenAccountReason::CpiGuard,
            "The creator's token account has CpiGuard on, which makes the deposit fail. Turn it off first."
                .into(),
        ));
    }
    if account.frozen {
        return Err(source_error(
            &source,
            TokenAccountReason::Frozen,
            "The creator's token account is frozen.".into(),
        ));
    }
    if u128::from(account.amount) < total {
        return Err(source_error(
            &source,
            TokenAccountReason::InsufficientBalance,
            format!(
                "The creator's token account holds {}, below the {total} to deposit.",
                account.amount
            ),
        ));
    }
    let instruction = CreateBountyToken {
        creator: *creator,
        bounty,
        mint,
        creator_token_account: source,
        vault,
        token_program: read.token_program,
        associated_token_program: ASSOCIATED_TOKEN,
        system_program: SYSTEM,
    }
    .instruction(CreateBountyTokenInstructionArgs {
        id,
        box_side,
        max_winners,
        mode,
        schemes,
        prize_per_winner,
        commit_deadline: deadlines.commit_deadline,
        reveal_deadline: deadlines.reveal_deadline,
        cells,
    });
    let mut work = work(vec![Part::CreateToken {
        box_side,
        givens,
        token: mint_variant(kind, read.parsed.extensions.len()),
    }]);
    // The program searches the bounty address and the vault's associated address, and the
    // Associated Token Account program searches the vault's again.
    work.search_bumps = vec![bounty_bump, vault_bump];
    work.associated_bumps = vec![vault_bump];
    Ok(CreatePlan {
        prepared: Prepared {
            instructions: vec![instruction],
            compute_units: compute_unit_limit(&work),
        },
        bounty,
        deadlines,
        mint: Some(read.description),
    })
}

/// Builds `commit`.
pub(crate) fn build_commit(
    bounty: &BountyAccount,
    solver: &Address,
    commitment: [u8; 32],
) -> Prepared {
    let (submission, bump) = derive_submission(&bounty.address, solver);
    let instruction = Commit {
        solver: *solver,
        bounty: bounty.address,
        submission,
        system_program: SYSTEM,
    }
    .instruction(CommitInstructionArgs { commitment });
    let mut work = work(vec![Part::Commit]);
    work.search_bumps = vec![bump];
    Prepared {
        instructions: vec![instruction],
        compute_units: compute_unit_limit(&work),
    }
}

/// The claim part of an action: its instructions and what they cost.
pub(crate) struct ClaimPart {
    pub instructions: Vec<Instruction>,
    work: Work,
}

/// Builds the instructions that pay the solver of `submission` their prize: for a token bounty the
/// solver's associated token account, created idempotently by `payer` when missing. A claim never
/// pays another account. For a token bounty it reads the vault, the destination and the mint in
/// one request and refuses, before anything is signed, a claim that would fail: a frozen vault, or
/// a destination that is frozen, requires memos, holds another mint or has another owner.
pub(crate) fn build_claim_part(
    call: &Call,
    bounty: &BountyAccount,
    submission: &SubmissionAccount,
    solver_signs: bool,
    payer: &Address,
) -> Result<ClaimPart> {
    let solver = (submission.solver, solver_signs);
    let Some(token_program) = token_program_of(bounty.asset) else {
        let instruction = ClaimSol {
            solver,
            bounty: bounty.address,
            submission: submission.address,
        }
        .instruction();
        return Ok(ClaimPart {
            instructions: vec![instruction],
            work: work(vec![Part::ClaimSol]),
        });
    };
    let (Some(mint), Some(vault), Some(kind)) =
        (bounty.mint, bounty.vault, token_kind(bounty.asset))
    else {
        return Err(invalid_input(
            "bounty",
            "a token bounty without a mint or a vault",
        ));
    };
    let (destination, bump) =
        crate::programs::associated_token(&submission.solver, &mint, &token_program);
    let read = call.accounts(&[vault, destination, mint], Commitment::Confirmed, None)?;
    let [vault_snapshot, destination_snapshot, mint_snapshot] = read.value.as_slice() else {
        return Err(invalid_input(
            "bounty",
            "the node answered for other accounts",
        ));
    };
    let vault_account = interpret_token_account(
        vault_snapshot.as_ref(),
        &vault,
        kind,
        TokenAccountRole::Vault,
    )?;
    let Some(vault_account) = vault_account else {
        return Err(vault_error(
            &vault,
            TokenAccountReason::Missing,
            &format!("The bounty's vault {vault} holds no token account, so no prize can be paid."),
        ));
    };
    if vault_account.frozen {
        return Err(vault_error(
            &vault,
            TokenAccountReason::Frozen,
            "The bounty's vault is frozen by the mint's freeze authority, so no prize can be paid from it.",
        ));
    }
    let variant = token_variant(kind, mint_snapshot.as_ref());
    let existing = interpret_token_account(
        destination_snapshot.as_ref(),
        &destination,
        kind,
        TokenAccountRole::Destination,
    )?;
    let mut instructions = Vec::new();
    let mut work = work(vec![Part::ClaimToken(variant)]);
    // A claim sent by someone else makes the program search the destination's address; the
    // creation of the account searches it in the Associated Token Account program.
    work.search_bumps = vec![bump];
    match existing {
        None => {
            instructions.push(create_associated_token_idempotent(
                payer,
                &destination,
                &submission.solver,
                &mint,
                &token_program,
            ));
            work.associated_bumps = vec![bump];
            work.created = vec![variant];
        }
        Some(account) => assert_can_receive(&destination, &account, &mint, &submission.solver)?,
    }
    instructions.push(
        ClaimToken {
            solver,
            bounty: bounty.address,
            submission: submission.address,
            mint,
            vault,
            solver_token_account: destination,
            token_program,
        }
        .instruction(),
    );
    Ok(ClaimPart { instructions, work })
}

/// Builds `reveal`, with the claim of the same solver when one is given.
pub(crate) fn build_reveal(
    bounty: &BountyAccount,
    submission: &SubmissionAccount,
    solver: &Address,
    solution: &[u8],
    claim: Option<ClaimPart>,
) -> Result<Prepared> {
    bounty.board.check_solution(solution)?;
    let reveal = Reveal {
        solver: *solver,
        bounty: bounty.address,
        submission: submission.address,
    }
    .instruction(RevealInstructionArgs {
        solution: solution.to_vec(),
    });
    let mut work = work(vec![Part::Reveal {
        box_side: bounty.board.box_side(),
    }]);
    let mut instructions = vec![reveal];
    if let Some(claim) = claim {
        instructions.extend(claim.instructions);
        work.parts.extend(claim.work.parts);
        work.search_bumps.extend(claim.work.search_bumps);
        work.associated_bumps.extend(claim.work.associated_bumps);
        work.created.extend(claim.work.created);
    }
    Ok(Prepared {
        instructions,
        compute_units: compute_unit_limit(&work),
    })
}

/// Builds a claim alone.
pub(crate) fn build_claim(claim: ClaimPart) -> Prepared {
    Prepared {
        compute_units: compute_unit_limit(&claim.work),
        instructions: claim.instructions,
    }
}

/// What building a close gives.
pub(crate) struct ClosePlan {
    pub prepared: Prepared,
    /// What the call returns to the creator.
    pub refund: u64,
    /// Whether the accounts are closed.
    pub closes_accounts: bool,
}

/// Builds `close_bounty_*`. For a token bounty the creator's associated token account is created
/// only when the close transfers tokens (a refund, or a vault balance to sweep), and the mint is
/// read only then, so the final close works after the issuer has closed the mint (spec 5.3).
pub(crate) fn build_close(
    call: &Call,
    bounty: &BountyAccount,
    creator: &Address,
    payer: &Address,
    vault_balance: Option<u64>,
) -> Result<ClosePlan> {
    let refund = refundable(bounty);
    let closes_accounts = unpaid_winners(bounty) == 0;
    let Some(token_program) = token_program_of(bounty.asset) else {
        let instruction = CloseBountySol {
            creator: *creator,
            bounty: bounty.address,
        }
        .instruction();
        return Ok(ClosePlan {
            prepared: Prepared {
                instructions: vec![instruction],
                compute_units: compute_unit_limit(&work(vec![Part::CloseSol])),
            },
            refund,
            closes_accounts,
        });
    };
    let (Some(mint), Some(vault), Some(kind)) =
        (bounty.mint, bounty.vault, token_kind(bounty.asset))
    else {
        return Err(invalid_input(
            "bounty",
            "a token bounty without a mint or a vault",
        ));
    };
    let (destination, bump) = crate::programs::associated_token(creator, &mint, &token_program);
    let left = vault_balance.map_or(0, |balance| balance.saturating_sub(refund));
    let transfers = refund > 0 || (closes_accounts && left > 0);
    let mut instructions = Vec::new();
    let mut work = work(Vec::new());
    // Without a transfer the mint is not read, so a mint the issuer has closed does not stop the
    // final close. A Token-2022 mint that is not read is sized as the dearest case.
    let mut variant = mint_variant(kind, 1);
    if transfers {
        let read = call.accounts(&[mint, destination], Commitment::Confirmed, None)?;
        let [mint_snapshot, destination_snapshot] = read.value.as_slice() else {
            return Err(invalid_input(
                "bounty",
                "the node answered for other accounts",
            ));
        };
        let Some(mint_snapshot) = mint_snapshot.as_ref() else {
            return Err(Error::UnsupportedMint(Box::new(UnsupportedMint {
                mint,
                reason: MintReason::NotFound,
            })));
        };
        variant = token_variant(kind, Some(mint_snapshot));
        match interpret_token_account(
            destination_snapshot.as_ref(),
            &destination,
            kind,
            TokenAccountRole::Destination,
        )? {
            None => {
                instructions.push(create_associated_token_idempotent(
                    payer,
                    &destination,
                    creator,
                    &mint,
                    &token_program,
                ));
                work.associated_bumps = vec![bump];
                work.created = vec![variant];
            }
            Some(account) => assert_can_receive(&destination, &account, &mint, creator)?,
        }
    }
    work.parts.push(Part::CloseToken(variant));
    instructions.push(
        CloseBountyToken {
            creator: *creator,
            bounty: bounty.address,
            mint,
            vault,
            creator_token_account: destination,
            token_program,
        }
        .instruction(),
    );
    Ok(ClosePlan {
        prepared: Prepared {
            instructions,
            compute_units: compute_unit_limit(&work),
        },
        refund,
        closes_accounts,
    })
}

/// Builds `close_submission`; the bounty is the address stored in the submission, which may hold no
/// account.
pub(crate) fn build_close_submission(solver: &Address, submission: &SubmissionAccount) -> Prepared {
    let instruction = CloseSubmission {
        solver: *solver,
        submission: submission.address,
        bounty: submission.bounty,
    }
    .instruction();
    Prepared {
        instructions: vec![instruction],
        compute_units: compute_unit_limit(&work(vec![Part::CloseSubmission])),
    }
}

/// The token balance of a bounty's vault; `None` for SOL.
pub(crate) fn read_vault_balance(call: &Call, bounty: &BountyAccount) -> Result<Option<u64>> {
    let Some(vault) = bounty.vault.filter(|_| bounty.asset != AssetKind::Sol) else {
        return Ok(None);
    };
    let read = call.accounts(&[vault], Commitment::Confirmed, None)?;
    let amount = read
        .value
        .first()
        .and_then(Option::as_ref)
        .and_then(|snapshot| snapshot.data.get(64..72))
        .and_then(|bytes| <[u8; 8]>::try_from(bytes).ok())
        .map_or(0, u64::from_le_bytes);
    Ok(Some(amount))
}
