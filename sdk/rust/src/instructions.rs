//! Instruction builders in task terms (spec 7.2 "Task terms"). Each validates its input, reads what
//! it needs from the chain, derives every address and returns the program's instructions with the
//! compute limit for them. Nothing is signed or sent.

use solana_address::Address;
use solana_instruction::Instruction;
use sudoku_bounty_client::instructions::CommitInstructionArgs;
use sudoku_bounty_client::instructions::{
    ClaimSol, ClaimToken, CloseBountySol, CloseBountyToken, CloseProofUpload, CloseSubmission,
    CloseWinnerRecord, Commit, CreateBountySol, CreateBountySolInstructionArgs, CreateBountyToken,
    CreateBountyTokenInstructionArgs, ResizeProofUpload, ResizeProofUploadInstructionArgs, Reveal,
    RevealInstructionArgs, SubmitProofSol, SubmitProofSolInstructionArgs, SubmitProofToken,
    SubmitProofTokenInstructionArgs, SubmitUploadedProofSol, SubmitUploadedProofToken,
    WriteProofUpload, WriteProofUploadInstructionArgs,
};

use crate::accounts::{
    derive_bounty, derive_proof_upload, derive_submission, derive_winner_record, mode_byte,
    token_program_of, PROOF_UPLOAD_HEADER,
};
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
use crate::provers::check_scheme;
use crate::retry::Call;
use crate::transport::Commitment;
use crate::types::{
    AssetDescription, AssetKind, BountyAccount, CreateBounty, Deadlines, Prize, SubmissionAccount,
    WinnerRecordAccount,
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

/// The prize per winner of a create, checked. A proof-mode schedule's scheme must be in the table
/// for the board size (spec 7.5).
pub(crate) fn validate_create(input: &CreateBounty) -> Result<(Option<Address>, u64)> {
    input.board.check_givens()?;
    check_winners(input.winners)?;
    if let Some(scheme) = input.schedule.scheme() {
        check_scheme(scheme, input.board.box_side())?;
    }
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
    // The form of the schedule decides the mode; commit-reveal has no scheme (spec 5.3, 15.10).
    let (mode, scheme) = (
        mode_byte(input.schedule.mode()),
        input.schedule.scheme().unwrap_or(0),
    );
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
            scheme,
            prize_per_winner,
            commit_deadline: deadlines.commit_deadline,
            reveal_deadline: deadlines.reveal_deadline,
            cells,
        });
        let mut work = work(vec![Part::CreateSol {
            box_side,
            scheme: input.schedule.scheme(),
            givens,
        }]);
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
        scheme,
        prize_per_winner,
        commit_deadline: deadlines.commit_deadline,
        reveal_deadline: deadlines.reveal_deadline,
        cells,
    });
    let mut work = work(vec![Part::CreateToken {
        box_side,
        scheme: input.schedule.scheme(),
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

/// The solver's token account that a payout from a bounty's vault goes to, and what it takes.
struct Payout {
    mint: Address,
    vault: Address,
    token_program: Address,
    /// The solver's associated token account.
    destination: Address,
    /// Its bump.
    bump: u8,
    variant: TokenVariant,
    /// Its creation by the payer, idempotent, when it is missing.
    create: Option<Instruction>,
}

/// Reads the vault, the solver's associated token account and the mint in one request, and
/// refuses, before anything is signed, a payout that would fail: a frozen vault, or a destination
/// that is frozen, requires memos, holds another mint or has another owner. A missing destination
/// is created by `payer`. `None` for SOL.
fn token_payout(
    call: &Call,
    bounty: &BountyAccount,
    solver: &Address,
    payer: &Address,
) -> Result<Option<Payout>> {
    let Some(token_program) = token_program_of(bounty.asset) else {
        return Ok(None);
    };
    let (Some(mint), Some(vault), Some(kind)) =
        (bounty.mint, bounty.vault, token_kind(bounty.asset))
    else {
        return Err(invalid_input(
            "bounty",
            "a token bounty without a mint or a vault",
        ));
    };
    let (destination, bump) = crate::programs::associated_token(solver, &mint, &token_program);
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
    let create = match existing {
        None => Some(create_associated_token_idempotent(
            payer,
            &destination,
            solver,
            &mint,
            &token_program,
        )),
        Some(account) => {
            assert_can_receive(&destination, &account, &mint, solver)?;
            None
        }
    };
    Ok(Some(Payout {
        mint,
        vault,
        token_program,
        destination,
        bump,
        variant,
        create,
    }))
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
    let Some(payout) = token_payout(call, bounty, &submission.solver, payer)? else {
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
    let mut instructions = Vec::new();
    let mut work = work(vec![Part::ClaimToken(payout.variant)]);
    // A claim sent by someone else makes the program search the destination's address; the
    // creation of the account searches it in the Associated Token Account program.
    work.search_bumps = vec![payout.bump];
    if let Some(create) = payout.create {
        instructions.push(create);
        work.associated_bumps = vec![payout.bump];
        work.created = vec![payout.variant];
    }
    instructions.push(
        ClaimToken {
            solver,
            bounty: bounty.address,
            submission: submission.address,
            mint: payout.mint,
            vault: payout.vault,
            solver_token_account: payout.destination,
            token_program: payout.token_program,
        }
        .instruction(),
    );
    Ok(ClaimPart { instructions, work })
}

/// Checks, for a token bounty, that the solver's token account can take a prize, as a claim does:
/// what `solve` refuses before it proves.
pub(crate) fn check_payout(
    call: &Call,
    bounty: &BountyAccount,
    solver: &Address,
    payer: &Address,
) -> Result<()> {
    token_payout(call, bounty, solver, payer).map(|_| ())
}

/// Where a submit takes its proof from.
#[derive(Clone, Copy)]
pub(crate) enum ProofSource<'a> {
    /// The instruction's data.
    Data(&'a [u8]),
    /// The solver's proof upload on the bounty, which the same transaction closes.
    Upload,
}

/// Builds `submit_proof_*`, or `submit_uploaded_proof_*` and `close_proof_upload`: for a token
/// bounty with the creation of the solver's associated token account by `payer` when it is
/// missing, after the checks of a claim.
pub(crate) fn build_submit_proof(
    call: &Call,
    bounty: &BountyAccount,
    solver: &Address,
    payer: &Address,
    proof: ProofSource<'_>,
) -> Result<Prepared> {
    let (proof_upload, _) = derive_proof_upload(&bounty.address, solver);
    let uploaded = |instructions: &mut Vec<Instruction>, work: &mut Work| {
        instructions.push(close_upload(solver, &proof_upload));
        work.parts.extend([Part::ReadUpload, Part::CloseUpload]);
    };
    let (winner_record, record_bump) = derive_winner_record(&bounty.address, solver);
    let box_side = bounty.board.box_side();
    let Some(payout) = token_payout(call, bounty, solver, payer)? else {
        let mut work = work(vec![Part::SubmitProofSol {
            box_side,
            scheme: bounty.scheme,
        }]);
        work.search_bumps = vec![record_bump];
        let mut instructions = Vec::new();
        match proof {
            ProofSource::Data(proof) => instructions.push(
                SubmitProofSol {
                    solver: *solver,
                    bounty: bounty.address,
                    winner_record,
                    system_program: SYSTEM,
                }
                .instruction(SubmitProofSolInstructionArgs {
                    proof: proof.to_vec(),
                }),
            ),
            ProofSource::Upload => {
                instructions.push(
                    SubmitUploadedProofSol {
                        solver: *solver,
                        bounty: bounty.address,
                        winner_record,
                        proof_upload,
                        system_program: SYSTEM,
                    }
                    .instruction(),
                );
                uploaded(&mut instructions, &mut work);
            }
        }
        return Ok(Prepared {
            instructions,
            compute_units: compute_unit_limit(&work),
        });
    };
    let mut instructions = Vec::new();
    let mut work = work(vec![Part::SubmitProofToken {
        box_side,
        scheme: bounty.scheme,
        token: payout.variant,
    }]);
    // The program searches the record's address. The solver signs, so it does not search the
    // destination's; the creation of the account searches it in the Associated Token Account
    // program.
    work.search_bumps = vec![record_bump];
    if let Some(create) = payout.create {
        instructions.push(create);
        work.associated_bumps = vec![payout.bump];
        work.created = vec![payout.variant];
    }
    match proof {
        ProofSource::Data(proof) => instructions.push(
            SubmitProofToken {
                solver: *solver,
                bounty: bounty.address,
                winner_record,
                mint: payout.mint,
                vault: payout.vault,
                solver_token_account: payout.destination,
                token_program: payout.token_program,
                system_program: SYSTEM,
            }
            .instruction(SubmitProofTokenInstructionArgs {
                proof: proof.to_vec(),
            }),
        ),
        ProofSource::Upload => {
            instructions.push(
                SubmitUploadedProofToken {
                    solver: *solver,
                    bounty: bounty.address,
                    winner_record,
                    proof_upload,
                    mint: payout.mint,
                    vault: payout.vault,
                    solver_token_account: payout.destination,
                    token_program: payout.token_program,
                    system_program: SYSTEM,
                }
                .instruction(),
            );
            uploaded(&mut instructions, &mut work);
        }
    }
    Ok(Prepared {
        instructions,
        compute_units: compute_unit_limit(&work),
    })
}

/// The most an upload can be created with and grow by in one instruction (spec 15.10).
const MAX_RESIZE: usize = 10_240;

/// Builds the `resize_proof_upload` instructions that bring an upload to `proof_len` bytes of
/// proof, from the `held` it has now, or from nothing. Each one goes as far as an instruction can.
pub(crate) fn build_resize_upload(
    bounty: &Address,
    solver: &Address,
    held: Option<usize>,
    proof_len: usize,
) -> Result<Prepared> {
    let (proof_upload, bump) = derive_proof_upload(bounty, solver);
    let length = u32::try_from(proof_len)
        .map_err(|_| invalid_input("proof", "The proof is too large for an upload."))?;
    let target = PROOF_UPLOAD_HEADER.saturating_add(proof_len);
    let count = match held {
        None => target.div_ceil(MAX_RESIZE),
        Some(held) => proof_len.saturating_sub(held).div_ceil(MAX_RESIZE).max(1),
    };
    let instruction = ResizeProofUpload {
        solver: *solver,
        bounty: *bounty,
        proof_upload,
        system_program: SYSTEM,
    }
    .instruction(ResizeProofUploadInstructionArgs { length });
    let mut work = work(vec![Part::ResizeUpload; count]);
    work.search_bumps = vec![bump; count];
    Ok(Prepared {
        instructions: vec![instruction; count],
        compute_units: compute_unit_limit(&work),
    })
}

/// Builds one `write_proof_upload`.
pub(crate) fn build_write_upload(
    upload: &Address,
    solver: &Address,
    offset: u32,
    chunk: &[u8],
) -> Prepared {
    let instruction = WriteProofUpload {
        solver: *solver,
        proof_upload: *upload,
    }
    .instruction(WriteProofUploadInstructionArgs {
        offset,
        chunk: chunk.to_vec(),
    });
    Prepared {
        instructions: vec![instruction],
        compute_units: compute_unit_limit(&work(vec![Part::WriteUpload])),
    }
}

fn close_upload(solver: &Address, upload: &Address) -> Instruction {
    CloseProofUpload {
        solver: *solver,
        proof_upload: *upload,
    }
    .instruction()
}

/// Builds `close_proof_upload`.
pub(crate) fn build_close_upload(solver: &Address, upload: &Address) -> Prepared {
    Prepared {
        instructions: vec![close_upload(solver, upload)],
        compute_units: compute_unit_limit(&work(vec![Part::CloseUpload])),
    }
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

/// Builds `close_winner_record`; the bounty is the address stored in the record, which may hold no
/// account.
pub(crate) fn build_close_winner_record(
    solver: &Address,
    record: &WinnerRecordAccount,
) -> Prepared {
    let instruction = CloseWinnerRecord {
        solver: *solver,
        winner_record: record.address,
        bounty: record.bounty,
    }
    .instruction();
    Prepared {
        instructions: vec![instruction],
        compute_units: compute_unit_limit(&work(vec![Part::CloseWinnerRecord])),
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
