//! Impostor tests: for every instruction (spec 5.3 and 15.10, discriminators 0 to 16),
//! each account is replaced in turn by an impostor and the instruction must
//! refuse it.
//!
//! One table row per instruction holds a valid baseline and, for every account
//! slot, what the spec asks of it: signer or not, writable or not, the expected
//! owner, and whether its address is fixed. The impostors applied to a slot are
//! the ones those requirements make relevant:
//!
//! - **wrong owner**: same address, data and lamports, owner changed to a fresh
//!   random program id;
//! - **not a signer** and **not writable**: the flag cleared on a slot that
//!   needs it;
//! - **wrong address**: an exact copy at another address, on a slot whose
//!   address is fixed (a PDA, an associated token account, a program id, or an
//!   address stored in the bounty);
//! - **wrong program**: a program slot given another executable account;
//! - **substitute**: a different wallet where the slot's address seeds a PDA or
//!   names the payee (the wrong signer, the wrong payee);
//! - **wrong authority** and **wrong mint**: a token account whose owner field
//!   or mint field is not the expected one;
//! - **duplicate**: a destination that is the vault.
//!
//! Expectations come from `docs/spec.md` 5.3, 5.6 and 5.7 and `REVIEW.md`
//! section 2, never from what the program does. Where the spec names an error
//! (a missing signature, a wrong program id, `AccountNotWritable`,
//! `VaultMismatch`, `MintMismatch`, `BountyMismatch`, `DestinationNotOwned`,
//! `DuplicateAccounts`, `UnsupportedTokenProgram`, `WrongAsset`) the test
//! asserts it. Where a token program refuses the input, the token program's
//! own error is asserted and the test says so. Where the spec names no error
//! (a wrong owner or a wrong PDA, for which 5.7 only says that a standard error
//! that describes the check exactly is used), the test asserts that the
//! instruction fails, that the failure is not a panic, an exhausted budget or
//! a decoding error, and that no account changed. Those cases are marked
//! `Expect::Refused`.
//!
//! The only internals of the program used are `Instruction::try_from`, for the
//! guard that every discriminator it accepts has a row, and the program id.

mod common;

use common::code::*;
use common::proof::*;
use common::token::codes::*;
use common::token::*;
use common::upload::*;
use common::*;
use solana_account::Account;
use solana_address::Address;
use sudoku_bounty::instruction::Instruction as ProgramInstruction;

// ---------------------------------------------------------------------------
// What a slot is, what an impostor must produce
// ---------------------------------------------------------------------------

/// The error an impostor must produce.
#[derive(Clone, Debug)]
enum Expect {
    /// This exact error reaches the caller.
    Is(InstructionError),
    /// The spec names no specific error: the instruction fails, not by a
    /// panic, an exhausted budget or a decoding error, and changes nothing.
    /// The text says what refuses it.
    Refused(&'static str),
}

fn is_custom(code: u32) -> Expect {
    Expect::Is(custom(code))
}

/// A missing signature (spec 5.7: `MissingRequiredSignature`).
fn missing_signature() -> Expect {
    Expect::Is(InstructionError::MissingRequiredSignature)
}

/// A wrong program id (spec 5.7: `IncorrectProgramId`).
fn incorrect_program_id() -> Expect {
    Expect::Is(InstructionError::IncorrectProgramId)
}

/// What the spec requires of an account's owner.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Owner {
    /// Not constrained by the spec for this instruction.
    Any,
    /// This program.
    Program,
    /// The bounty's token program.
    Token,
    /// The System Program: a wallet that pays through a System Program call.
    System,
    /// Nothing is created there yet (owned by the System Program, no data), or
    /// the thing created there earlier by this program or a token program.
    Absent,
}

struct Slot {
    name: &'static str,
    signer: bool,
    writable: bool,
    owner: Owner,
    wrong_owner: Expect,
    /// An exact copy at another address, when the address is fixed.
    wrong_address: Option<Expect>,
    /// Another wallet, when the slot's address seeds a PDA or names a payee.
    substitute: Option<Expect>,
    /// Other executable accounts in place of a program slot.
    programs: Vec<(Address, Expect)>,
    /// A token account whose owner field is a stranger.
    wrong_authority: Option<Expect>,
    /// A token account of another mint.
    wrong_mint: Option<Expect>,
    /// The address of another slot (the vault) in this one.
    duplicate_of: Option<(usize, Expect)>,
}

impl Slot {
    fn new(name: &'static str, signer: bool, writable: bool) -> Self {
        Slot {
            name,
            signer,
            writable,
            owner: Owner::Any,
            wrong_owner: Expect::Refused("unused"),
            wrong_address: None,
            substitute: None,
            programs: vec![],
            wrong_authority: None,
            wrong_mint: None,
            duplicate_of: None,
        }
    }
    fn owner(mut self, owner: Owner, wrong: Expect) -> Self {
        self.owner = owner;
        self.wrong_owner = wrong;
        self
    }
    fn address(mut self, wrong: Expect) -> Self {
        self.wrong_address = Some(wrong);
        self
    }
    fn substitute(mut self, wrong: Expect) -> Self {
        self.substitute = Some(wrong);
        self
    }
    fn program(mut self, other: Address, wrong: Expect) -> Self {
        self.programs.push((other, wrong));
        self
    }
    fn authority(mut self, wrong: Expect) -> Self {
        self.wrong_authority = Some(wrong);
        self
    }
    fn mint(mut self, wrong: Expect) -> Self {
        self.wrong_mint = Some(wrong);
        self
    }
    fn duplicate_of(mut self, other: usize, wrong: Expect) -> Self {
        self.duplicate_of = Some((other, wrong));
        self
    }
}

struct Baseline {
    case: Case,
    /// `Clock.unix_timestamp` the baseline succeeds at.
    time: i64,
    slots: Vec<Slot>,
}

/// One instruction of the program.
struct Row {
    discriminator: u8,
    name: &'static str,
    /// The account count of the spec's list in 5.3.
    spec_accounts: usize,
    /// `None` for the SOL instructions; token instructions run once per kind.
    build: fn(Option<MintKind>) -> Baseline,
    /// Whether the row runs on the build with the devnet test keys, which the
    /// proof-mode instructions need to succeed.
    devnet: bool,
}

/// The mint kinds token rows run with: one per token program.
const KINDS: [MintKind; 2] = [MintKind::Spl, MintKind::Token2022];

/// The clock of the proof-mode baselines.
const T_PROOF: i64 = NOW + 10;
const T_COMMIT: i64 = NOW + 10;
const T_REVEAL: i64 = REVEAL_OPENS + 10;

fn with_programs(mut case: Case) -> Case {
    for (a, acct) in program_accounts() {
        if !case.accounts.iter().any(|(k, _)| *k == a) {
            case.accounts.push((a, acct));
        }
    }
    case
}

fn other_token_program(kind: MintKind) -> Address {
    if kind == MintKind::Spl {
        token_2022_program()
    } else {
        token_program()
    }
}

// Slot definitions shared by several rows -----------------------------------

fn system_slot() -> Slot {
    Slot::new("system program", false, false)
        .address(incorrect_program_id())
        .program(token_program(), incorrect_program_id())
}

fn bounty_slot() -> Slot {
    Slot::new("bounty", false, true)
        .owner(
            Owner::Program,
            Expect::Refused("this program: the account must exist and be owned by it"),
        )
        .address(Expect::Refused(
            "this program: the Bounty address is checked against (creator, id)",
        ))
}

fn submission_slot() -> Slot {
    Slot::new("submission", false, true)
        .owner(
            Owner::Program,
            Expect::Refused("this program: the account must exist and be owned by it"),
        )
        .address(Expect::Refused(
            "this program: the Submission address is checked against (bounty, solver)",
        ))
}

/// A wallet that signs (and perhaps pays) and seeds a PDA.
fn wallet_slot(name: &'static str, signer: bool, writable: bool) -> Slot {
    Slot::new(name, signer, writable).substitute(Expect::Refused(
        "this program: the PDA or the stored creator no longer matches this account",
    ))
}

/// The token program slot of a token instruction on a bounty of `kind`.
fn token_program_slot(kind: MintKind, creating: bool) -> Slot {
    let other = if creating {
        Expect::Refused(
            "this program: the mint is not owned by the token program passed in (5.3 create)",
        )
    } else {
        // Spec 5.3: the token program passed in must match `asset`.
        is_custom(WRONG_ASSET)
    };
    Slot::new("token program", false, false)
        .address(is_custom(UNSUPPORTED_TOKEN_PROGRAM))
        .program(ata_program(), is_custom(UNSUPPORTED_TOKEN_PROGRAM))
        .program(other_token_program(kind), other)
}

// ---------------------------------------------------------------------------
// The rows, one per instruction
// ---------------------------------------------------------------------------

fn build_create_sol(_: Option<MintKind>) -> Baseline {
    let creator = unique();
    let case = with_programs(create_case(&creator, &CreateArgs::new(1)));
    Baseline {
        case,
        time: NOW,
        slots: vec![
            // The creator pays the rent and the prize through the System
            // Program: the runtime refuses a payer that program does not own.
            wallet_slot("creator", true, true).owner(
                Owner::System,
                Expect::Refused("System Program: refuses to debit an account it does not own"),
            ),
            Slot::new("bounty", false, true)
                .owner(
                    Owner::Absent,
                    Expect::Refused("this program or the System Program: not an unused address"),
                )
                .address(Expect::Refused(
                    "this program: the Bounty address is the PDA for (creator, id)",
                )),
            system_slot(),
        ],
    }
}

fn build_create_token(kind: Option<MintKind>) -> Baseline {
    let kind = kind.expect("token row");
    let fx = TokFx::new(kind);
    let (case, _source) = fx.create_case(&fx.create_args(1));
    Baseline {
        case,
        time: NOW,
        slots: vec![
            wallet_slot("creator", true, true).owner(
                Owner::System,
                Expect::Refused("System Program: refuses to debit an account it does not own"),
            ),
            Slot::new("bounty", false, true)
                .owner(
                    Owner::Absent,
                    Expect::Refused("this program or the System Program: not an unused address"),
                )
                .address(Expect::Refused(
                    "this program: the Bounty address is the PDA for (creator, id)",
                )),
            Slot::new("mint", false, false).owner(
                Owner::Token,
                Expect::Refused("this program: the token program must own the mint (5.3, 5.6)"),
            ),
            Slot::new("creator token account", false, true)
                .owner(
                    Owner::Token,
                    Expect::Refused("token program: refuses a source account it does not own"),
                )
                // The token program refuses these in TransferChecked.
                .authority(is_custom(TOKEN_OWNER_MISMATCH))
                .mint(is_custom(TOKEN_MINT_MISMATCH))
                // Spec 5.3: the creator's token account is never the vault.
                .duplicate_of(4, is_custom(DUPLICATE_ACCOUNTS)),
            Slot::new("vault", false, true)
                .owner(
                    Owner::Absent,
                    Expect::Refused(
                        "Associated Token Account program or this program: not an unused address or a fresh vault",
                    ),
                )
                // Spec 5.3, 5.7: at creation the vault is the Bounty's
                // associated token account for the mint.
                .address(is_custom(VAULT_MISMATCH)),
            token_program_slot(kind, true),
            Slot::new("associated token account program", false, false)
                .address(incorrect_program_id())
                .program(token_program(), incorrect_program_id()),
            system_slot(),
        ],
    }
}

fn build_commit(_: Option<MintKind>) -> Baseline {
    let creator = unique();
    let solver = unique();
    let mut bounty = BountyState::new(&creator, 1);
    bounty.commit_count = 3;
    let c = commitment(&bounty.address(), &solver, &solution(2));
    let case = with_programs(commit_case(&bounty, &solver, &c, None));
    Baseline {
        case,
        time: T_COMMIT,
        slots: vec![
            // The solver pays the submission's rent through the System Program.
            wallet_slot("solver", true, true).owner(
                Owner::System,
                Expect::Refused("System Program: refuses to debit an account it does not own"),
            ),
            bounty_slot(),
            Slot::new("submission", false, true)
                .owner(
                    Owner::Absent,
                    Expect::Refused(
                        "this program: an address in use by an account that is not a Submission",
                    ),
                )
                .address(Expect::Refused(
                    "this program: the Submission address is the PDA for (bounty, signer)",
                )),
            system_slot(),
        ],
    }
}

fn build_reveal(_: Option<MintKind>) -> Baseline {
    let creator = unique();
    let solver = unique();
    let mut bounty = BountyState::new(&creator, 1);
    bounty.commit_count = 1;
    let sub = SubState::new(&bounty, &solver, 0, &solution(2));
    let case = with_programs(reveal_case(&bounty, &sub, &solver, &solution(2)));
    Baseline {
        case,
        time: T_REVEAL,
        slots: vec![
            // The solver only signs: its owner is not constrained.
            wallet_slot("solver", true, false),
            bounty_slot(),
            submission_slot(),
        ],
    }
}

fn claim_sol_fixture() -> (BountyState, SubState, Address) {
    let creator = unique();
    let solver = unique();
    let mut bounty = BountyState::new(&creator, 1);
    bounty.max_winners = 2;
    bounty.winners = vec![0];
    bounty.commit_count = 1;
    let sub = SubState::new(&bounty, &solver, 0, &solution(2)).verified();
    (bounty, sub, solver)
}

fn build_claim_sol(_: Option<MintKind>) -> Baseline {
    let (bounty, sub, solver) = claim_sol_fixture();
    let case = with_programs(claim_case(&bounty, &sub, &solver));
    Baseline {
        case,
        time: T_REVEAL,
        slots: vec![
            // The payee is credited by direct debit of the Bounty: its owner is
            // not constrained. Nobody has to sign.
            wallet_slot("solver", false, true),
            bounty_slot(),
            submission_slot(),
        ],
    }
}

fn claim_token_fixture(kind: MintKind) -> (TokFx, SubState) {
    let mut fx = TokFx::new(kind);
    fx.bounty.max_winners = 2;
    fx.bounty.winners = vec![0];
    let sub = fx.committed(0).verified();
    (fx, sub)
}

fn build_claim_token(kind: Option<MintKind>) -> Baseline {
    let kind = kind.expect("token row");
    let (fx, sub) = claim_token_fixture(kind);
    // The solver does not sign, so the destination must be its associated
    // token account (5.3 claim).
    let case = fx.claim_case(&sub, 2 * TOKEN_PRIZE, fx.solver_ata(0), false);
    Baseline {
        case,
        time: T_REVEAL,
        slots: vec![
            wallet_slot("solver", false, true),
            bounty_slot(),
            submission_slot(),
            Slot::new("mint", false, false)
                .owner(
                    Owner::Token,
                    Expect::Refused(
                        "this program or the token program: the mint is read for its decimals",
                    ),
                )
                // Spec 5.3: the mint equals `bounty.mint`.
                .address(is_custom(MINT_MISMATCH)),
            Slot::new("vault", false, true)
                .owner(
                    Owner::Token,
                    Expect::Refused("this program or the token program: not the vault's owner"),
                )
                // Spec 5.3: the vault equals `bounty.vault`.
                .address(is_custom(VAULT_MISMATCH)),
            Slot::new("solver token account", false, true)
                .owner(
                    Owner::Token,
                    Expect::Refused("this program or the token program: not a token account"),
                )
                // Spec 5.3: unsigned by the solver, the destination must be the
                // solver's associated token account, and its authority the solver.
                .address(is_custom(DESTINATION_NOT_OWNED))
                .authority(is_custom(DESTINATION_NOT_OWNED))
                // TransferChecked enforces the mint of the destination.
                .mint(is_custom(TOKEN_MINT_MISMATCH))
                // Spec 5.3: a destination is never the vault.
                .duplicate_of(4, is_custom(DUPLICATE_ACCOUNTS)),
            token_program_slot(kind, false),
        ],
    }
}

fn close_sol_fixture() -> (BountyState, Address) {
    let creator = unique();
    let mut bounty = BountyState::new(&creator, 1);
    bounty.max_winners = 3;
    bounty.commit_count = 10;
    (bounty, creator)
}

fn build_close_bounty_sol(_: Option<MintKind>) -> Baseline {
    let (bounty, creator) = close_sol_fixture();
    let mut case = close_bounty_case(&bounty, &creator);
    case.account_mut(&bounty.address()).lamports = rent(BOUNTY_LEN) + 3 * PRIZE;
    Baseline {
        case: with_programs(case),
        time: RD,
        slots: vec![
            // The creator is refunded by direct debit of the Bounty: its owner
            // is not constrained.
            wallet_slot("creator", true, true),
            bounty_slot(),
        ],
    }
}

fn build_close_bounty_token(kind: Option<MintKind>) -> Baseline {
    let kind = kind.expect("token row");
    let mut fx = TokFx::new(kind);
    fx.bounty.max_winners = 3;
    // No winners: all three prizes go back, so a transfer is made and the
    // destination and the mint are read (5.3 close).
    let case = fx.close_case(3 * TOKEN_PRIZE, fx.creator_dest(10));
    Baseline {
        case,
        time: RD,
        slots: vec![
            wallet_slot("creator", true, true),
            bounty_slot(),
            Slot::new("mint", false, false)
                .owner(
                    Owner::Token,
                    Expect::Refused(
                        "this program or the token program: the mint is read for its decimals",
                    ),
                )
                .address(is_custom(MINT_MISMATCH)),
            Slot::new("vault", false, true)
                .owner(
                    Owner::Token,
                    Expect::Refused("this program or the token program: not the vault's owner"),
                )
                .address(is_custom(VAULT_MISMATCH)),
            Slot::new("creator token account", false, true)
                .owner(
                    Owner::Token,
                    Expect::Refused("this program or the token program: not a token account"),
                )
                // Spec 5.3: when a transfer is made the account's authority
                // must be the creator.
                .authority(is_custom(DESTINATION_NOT_OWNED))
                .mint(is_custom(TOKEN_MINT_MISMATCH))
                // Spec 5.3: the destination is never the vault.
                .duplicate_of(3, is_custom(DUPLICATE_ACCOUNTS)),
            token_program_slot(kind, false),
        ],
    }
}

fn build_close_submission(_: Option<MintKind>) -> Baseline {
    let creator = unique();
    let solver = unique();
    let mut bounty = BountyState::new(&creator, 1);
    bounty.max_winners = 2;
    bounty.winners = vec![0];
    bounty.commit_count = 5;
    // Verified, not a winner (seq 3, winners [0]), bounty alive, same
    // instance: the third case of 5.3, which reads the Bounty.
    let sub = SubState::new(&bounty, &solver, 3, &solution(2)).verified();
    let case = with_programs(close_submission_case(
        &sub,
        &solver,
        &bounty.address(),
        bounty.account(),
    ));
    Baseline {
        case,
        time: T_REVEAL,
        slots: vec![
            // The rent comes back to the solver by direct debit of the
            // Submission: the solver's owner is not constrained.
            wallet_slot("solver", true, true),
            submission_slot(),
            // The bounty may be absent (5.3): an account that is not owned by
            // this program counts as absent and the close goes ahead, so there
            // is no wrong-owner impostor for this slot (instructions.rs covers
            // it). Its address is fixed by `submission.bounty` (5.3).
            Slot::new("bounty", false, false).address(is_custom(BOUNTY_MISMATCH)),
        ],
    }
}

// Proof mode (spec 15.10) ----------------------------------------------------

fn record_slot() -> Slot {
    Slot::new("winner record", false, true)
        .owner(
            Owner::Absent,
            Expect::Refused("this program: an address in use by something that is not a record"),
        )
        .address(Expect::Refused(
            "this program: the record address is the PDA for (bounty, signer)",
        ))
}

fn build_submit_proof_sol(_: Option<MintKind>) -> Baseline {
    let fx = ProofFx::new(2);
    let case = with_programs(fx.submit_case(&fx.proof()));
    Baseline {
        case,
        time: T_PROOF,
        slots: vec![
            // The solver pays the record's rent through the System Program.
            wallet_slot("solver", true, true).owner(
                Owner::System,
                Expect::Refused("System Program: refuses to debit an account it does not own"),
            ),
            bounty_slot(),
            record_slot(),
            system_slot(),
        ],
    }
}

fn build_submit_proof_token(kind: Option<MintKind>) -> Baseline {
    let kind = kind.expect("token row");
    let fx = ProofTokFx::new(kind, 2);
    let case = fx.submit_case(&fx.proof(), 2 * TOKEN_PRIZE);
    Baseline {
        case,
        time: T_PROOF,
        slots: vec![
            wallet_slot("solver", true, true).owner(
                Owner::System,
                Expect::Refused("System Program: refuses to debit an account it does not own"),
            ),
            bounty_slot(),
            record_slot(),
            Slot::new("mint", false, false)
                .owner(
                    Owner::Token,
                    Expect::Refused(
                        "this program or the token program: the mint is read for its decimals",
                    ),
                )
                // Spec 15.10: the mint is the bounty's own.
                .address(is_custom(MINT_MISMATCH)),
            Slot::new("vault", false, true)
                .owner(
                    Owner::Token,
                    Expect::Refused("this program or the token program: not the vault's owner"),
                )
                .address(is_custom(VAULT_MISMATCH)),
            // The solver signs, so the destination need not be their associated
            // token account: no wrong-address impostor (spec 15.10).
            Slot::new("solver token account", false, true)
                .owner(
                    Owner::Token,
                    Expect::Refused("this program or the token program: not a token account"),
                )
                .authority(is_custom(DESTINATION_NOT_OWNED))
                .mint(is_custom(TOKEN_MINT_MISMATCH))
                .duplicate_of(4, is_custom(DUPLICATE_ACCOUNTS)),
            token_program_slot(kind, false),
            system_slot(),
        ],
    }
}

fn build_close_winner_record(_: Option<MintKind>) -> Baseline {
    let fx = ProofFx::new(2);
    // The bounty is gone: nothing is at its address.
    let case = with_programs(fx.close_record_case(&fx.winner(), wallet(0)));
    Baseline {
        case,
        time: T_PROOF,
        slots: vec![
            // The rent comes back by direct debit of the record: the solver's
            // owner is not constrained.
            wallet_slot("solver", true, true),
            Slot::new("winner record", false, true)
                .owner(
                    Owner::Program,
                    Expect::Refused("this program: the account must exist and be owned by it"),
                )
                .address(Expect::Refused(
                    "this program: the record address is the PDA for (record.bounty, signer)",
                )),
            // The bounty may be absent (15.10); its address is fixed by the record.
            Slot::new("bounty", false, false).address(is_custom(BOUNTY_MISMATCH)),
        ],
    }
}

// Proof upload (spec 15.10) ---------------------------------------------------

fn seeds_error() -> Expect {
    Expect::Is(InstructionError::InvalidSeeds)
}

/// The upload of a solver, at its PDA, for an instruction that reads it.
fn upload_slot(writable: bool) -> Slot {
    Slot::new("proof upload", false, writable)
        .owner(
            Owner::Program,
            Expect::Refused("this program: the account must exist and be owned by it"),
        )
        .address(seeds_error())
}

fn build_resize_proof_upload(_: Option<MintKind>) -> Baseline {
    let fx = UploadFx::new();
    let case = with_programs(fx.create_case(100));
    Baseline {
        case,
        time: T_PROOF,
        slots: vec![
            // The solver pays the deposit through the System Program. The
            // upload's address is made from the signer: another wallet in its
            // place is another address.
            Slot::new("solver", true, true)
                .owner(
                    Owner::System,
                    Expect::Refused("System Program: refuses to debit an account it does not own"),
                )
                .substitute(seeds_error()),
            // The bounty is used for its address only (15.10): another account
            // in its place is another upload address.
            Slot::new("bounty", false, false).substitute(seeds_error()),
            Slot::new("proof upload", false, true)
                .owner(
                    Owner::Absent,
                    Expect::Refused(
                        "this program: an address in use by something that is not an upload",
                    ),
                )
                .address(seeds_error()),
            system_slot(),
        ],
    }
}

fn build_write_proof_upload(_: Option<MintKind>) -> Baseline {
    let fx = UploadFx::new();
    let case = with_programs(fx.write_case(10, &[1, 2, 3], fx.state(vec![0; 100]).account()));
    Baseline {
        case,
        time: T_PROOF,
        slots: vec![
            // The solver only signs; the address comes from it.
            Slot::new("solver", true, false).substitute(seeds_error()),
            upload_slot(true),
        ],
    }
}

fn build_close_proof_upload(_: Option<MintKind>) -> Baseline {
    let fx = UploadFx::new();
    let case = with_programs(fx.close_case(fx.state(vec![0; 100]).account()));
    Baseline {
        case,
        time: T_PROOF,
        slots: vec![
            // The deposit comes back by direct debit of the upload: the
            // solver's owner is not constrained.
            Slot::new("solver", true, true).substitute(seeds_error()),
            upload_slot(true),
        ],
    }
}

fn build_submit_uploaded_proof_sol(_: Option<MintKind>) -> Baseline {
    let fx = ProofFx::new(2);
    let case = with_programs(fx.submit_uploaded_case(fx.upload(&fx.proof()).account()));
    Baseline {
        case,
        time: T_PROOF,
        slots: vec![
            wallet_slot("solver", true, true).owner(
                Owner::System,
                Expect::Refused("System Program: refuses to debit an account it does not own"),
            ),
            bounty_slot(),
            record_slot(),
            // Read-only in 15.10: no not-writable impostor.
            upload_slot(false),
            system_slot(),
        ],
    }
}

fn build_submit_uploaded_proof_token(kind: Option<MintKind>) -> Baseline {
    let kind = kind.expect("token row");
    let fx = ProofTokFx::new(kind, 2);
    let case = fx.submit_uploaded_case(2 * TOKEN_PRIZE, fx.upload(&fx.proof()).account());
    Baseline {
        case,
        time: T_PROOF,
        slots: vec![
            wallet_slot("solver", true, true).owner(
                Owner::System,
                Expect::Refused("System Program: refuses to debit an account it does not own"),
            ),
            bounty_slot(),
            record_slot(),
            upload_slot(false),
            Slot::new("mint", false, false)
                .owner(
                    Owner::Token,
                    Expect::Refused(
                        "this program or the token program: the mint is read for its decimals",
                    ),
                )
                .address(is_custom(MINT_MISMATCH)),
            Slot::new("vault", false, true)
                .owner(
                    Owner::Token,
                    Expect::Refused("this program or the token program: not the vault's owner"),
                )
                .address(is_custom(VAULT_MISMATCH)),
            Slot::new("solver token account", false, true)
                .owner(
                    Owner::Token,
                    Expect::Refused("this program or the token program: not a token account"),
                )
                .authority(is_custom(DESTINATION_NOT_OWNED))
                .mint(is_custom(TOKEN_MINT_MISMATCH))
                .duplicate_of(5, is_custom(DUPLICATE_ACCOUNTS)),
            token_program_slot(kind, false),
            system_slot(),
        ],
    }
}

fn rows() -> Vec<Row> {
    vec![
        Row {
            discriminator: 0,
            name: "create_bounty_sol",
            spec_accounts: 3,
            build: build_create_sol,
            devnet: false,
        },
        Row {
            discriminator: 1,
            name: "create_bounty_token",
            spec_accounts: 8,
            build: build_create_token,
            devnet: false,
        },
        Row {
            discriminator: 2,
            name: "commit",
            spec_accounts: 4,
            build: build_commit,
            devnet: false,
        },
        Row {
            discriminator: 3,
            name: "reveal",
            spec_accounts: 3,
            build: build_reveal,
            devnet: false,
        },
        Row {
            discriminator: 4,
            name: "claim_sol",
            spec_accounts: 3,
            build: build_claim_sol,
            devnet: false,
        },
        Row {
            discriminator: 5,
            name: "claim_token",
            spec_accounts: 7,
            build: build_claim_token,
            devnet: false,
        },
        Row {
            discriminator: 6,
            name: "close_bounty_sol",
            spec_accounts: 2,
            build: build_close_bounty_sol,
            devnet: false,
        },
        Row {
            discriminator: 7,
            name: "close_bounty_token",
            spec_accounts: 6,
            build: build_close_bounty_token,
            devnet: false,
        },
        Row {
            discriminator: 8,
            name: "close_submission",
            spec_accounts: 3,
            build: build_close_submission,
            devnet: false,
        },
        Row {
            discriminator: 9,
            name: "submit_proof_sol",
            spec_accounts: 4,
            build: build_submit_proof_sol,
            devnet: true,
        },
        Row {
            discriminator: 10,
            name: "submit_proof_token",
            spec_accounts: 8,
            build: build_submit_proof_token,
            devnet: true,
        },
        Row {
            discriminator: 11,
            name: "close_winner_record",
            spec_accounts: 3,
            build: build_close_winner_record,
            devnet: true,
        },
        Row {
            discriminator: 12,
            name: "resize_proof_upload",
            spec_accounts: 4,
            build: build_resize_proof_upload,
            devnet: true,
        },
        Row {
            discriminator: 13,
            name: "write_proof_upload",
            spec_accounts: 2,
            build: build_write_proof_upload,
            devnet: true,
        },
        Row {
            discriminator: 14,
            name: "close_proof_upload",
            spec_accounts: 2,
            build: build_close_proof_upload,
            devnet: true,
        },
        Row {
            discriminator: 15,
            name: "submit_uploaded_proof_sol",
            spec_accounts: 5,
            build: build_submit_uploaded_proof_sol,
            devnet: true,
        },
        Row {
            discriminator: 16,
            name: "submit_uploaded_proof_token",
            spec_accounts: 9,
            build: build_submit_uploaded_proof_token,
            devnet: true,
        },
    ]
}

fn is_token_row(discriminator: u8) -> bool {
    matches!(discriminator, 1 | 5 | 7 | 10 | 16)
}

// ---------------------------------------------------------------------------
// Applying an impostor
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum Kind {
    WrongOwner,
    NotSigner,
    NotWritable,
    WrongAddress,
    WrongProgram,
    Substitute,
    WrongAuthority,
    WrongMint,
    Duplicate,
}

fn copy_case(case: &Case) -> Case {
    Case {
        ix: case.ix.clone(),
        accounts: case.accounts.clone(),
    }
}

/// The account of slot `idx`.
fn slot_account(case: &Case, idx: usize) -> (Address, Account) {
    let addr = case.ix.accounts[idx].pubkey;
    (addr, case.account(&addr).clone())
}

fn apply(base: &Case, idx: usize, slot: &Slot, kind: Kind, extra: usize) -> (Case, Expect) {
    let mut case = copy_case(base);
    let expect = match kind {
        Kind::WrongOwner => {
            let (addr, _) = slot_account(&case, idx);
            case.account_mut(&addr).owner = unique();
            slot.wrong_owner.clone()
        }
        Kind::NotSigner => {
            case.ix.accounts[idx].is_signer = false;
            missing_signature()
        }
        Kind::NotWritable => {
            case.ix.accounts[idx].is_writable = false;
            is_custom(ACCOUNT_NOT_WRITABLE)
        }
        Kind::WrongAddress | Kind::Substitute => {
            let (_, account) = slot_account(&case, idx);
            case = case.put(idx, unique(), account);
            if kind == Kind::WrongAddress {
                slot.wrong_address.clone().unwrap()
            } else {
                slot.substitute.clone().unwrap()
            }
        }
        Kind::WrongProgram => {
            let (other, expect) = &slot.programs[extra];
            assert!(
                case.accounts.iter().any(|(a, _)| a == other),
                "the replacing program {other} is not among the accounts"
            );
            case.ix.accounts[idx].pubkey = *other;
            expect.clone()
        }
        Kind::WrongAuthority => {
            let (addr, _) = slot_account(&case, idx);
            case.account_mut(&addr).data[32..64].copy_from_slice(unique().as_ref());
            slot.wrong_authority.clone().unwrap()
        }
        Kind::WrongMint => {
            let (addr, _) = slot_account(&case, idx);
            case.account_mut(&addr).data[0..32].copy_from_slice(unique().as_ref());
            slot.wrong_mint.clone().unwrap()
        }
        Kind::Duplicate => {
            let (other, expect) = slot.duplicate_of.clone().unwrap();
            case.ix.accounts[idx].pubkey = base.ix.accounts[other].pubkey;
            expect
        }
    };
    (case, expect)
}

/// The impostors a slot gets: (kind, index into `programs` for `WrongProgram`).
fn impostors_of(slot: &Slot) -> Vec<(Kind, usize)> {
    let mut out = vec![];
    if slot.owner != Owner::Any {
        out.push((Kind::WrongOwner, 0));
    }
    if slot.signer {
        out.push((Kind::NotSigner, 0));
    }
    if slot.writable {
        out.push((Kind::NotWritable, 0));
    }
    if slot.wrong_address.is_some() {
        out.push((Kind::WrongAddress, 0));
    }
    for i in 0..slot.programs.len() {
        out.push((Kind::WrongProgram, i));
    }
    if slot.substitute.is_some() {
        out.push((Kind::Substitute, 0));
    }
    if slot.wrong_authority.is_some() {
        out.push((Kind::WrongAuthority, 0));
    }
    if slot.wrong_mint.is_some() {
        out.push((Kind::WrongMint, 0));
    }
    if slot.duplicate_of.is_some() {
        out.push((Kind::Duplicate, 0));
    }
    out
}

/// Errors that say the program broke rather than refused.
fn is_unrelated(error: &InstructionError) -> bool {
    *error == not_enough_account_keys()
        || matches!(
            error,
            InstructionError::ProgramFailedToComplete
                | InstructionError::ComputationalBudgetExceeded
                | InstructionError::InvalidInstructionData
        )
}

/// Runs one impostor and returns a description of what went wrong, if
/// anything. `observed` receives the error that reached the caller.
fn check(
    m: &mollusk_svm::Mollusk,
    case: &Case,
    expect: &Expect,
    observed: &mut String,
) -> Option<String> {
    let res = case.run(m);
    let error = match &res.raw_result {
        Ok(()) => return Some("the instruction SUCCEEDED".to_string()),
        Err(e) => e.clone(),
    };
    *observed = format!("{error:?}");
    // A refused instruction changes nothing. Mollusk returns the inputs of a
    // failed instruction, so this guards the harness rather than the program.
    for (addr, before) in &case.accounts {
        let after = res
            .get_account(addr)
            .unwrap_or_else(|| panic!("no resulting account {addr}"));
        if after != before {
            return Some(format!("a failed instruction changed account {addr}"));
        }
    }
    match expect {
        Expect::Is(want) if *want != error => Some(format!("expected {want:?}, got {error:?}")),
        Expect::Refused(layer) if is_unrelated(&error) => Some(format!(
            "expected a refusal by {layer}, got the unrelated error {error:?}"
        )),
        _ => None,
    }
}

// ---------------------------------------------------------------------------
// Running a row
// ---------------------------------------------------------------------------

fn run_row(discriminator: u8) {
    let row = rows()
        .into_iter()
        .find(|r| r.discriminator == discriminator)
        .expect("a row for the discriminator");
    let kinds: Vec<Option<MintKind>> = if is_token_row(discriminator) {
        KINDS.iter().map(|k| Some(*k)).collect()
    } else {
        vec![None]
    };

    let mut failures: Vec<String> = vec![];
    let mut counts: std::collections::BTreeMap<Kind, usize> = Default::default();
    let mut total = 0;
    for kind in kinds {
        let base = (row.build)(kind);
        let label = format!("{} {:?}", row.name, kind);
        let m = if row.devnet {
            mollusk_tokens_devnet_at(base.time)
        } else {
            mollusk_tokens_at(base.time)
        };

        // The baseline must succeed: an impostor against a broken baseline
        // proves nothing.
        let res = base.case.run(&m);
        assert_eq!(
            res.raw_result,
            Ok(()),
            "{label}: the baseline does not succeed"
        );

        for (idx, slot) in base.slots.iter().enumerate() {
            for (imp, extra) in impostors_of(slot) {
                let (case, expect) = apply(&base.case, idx, slot, imp, extra);
                let mut observed = String::new();
                total += 1;
                *counts.entry(imp).or_default() += 1;
                let verdict = check(&m, &case, &expect, &mut observed);
                if std::env::var("IMPOSTORS_VERBOSE").is_ok() {
                    eprintln!(
                        "[{label}] slot {idx} ({}) {imp:?}#{extra}: {observed} (expected {expect:?})",
                        slot.name
                    );
                }
                if let Some(why) = verdict {
                    failures.push(format!(
                        "[{label}] slot {idx} ({}) {imp:?}: {why} (expected {expect:?})",
                        slot.name
                    ));
                }
            }
        }
    }
    eprintln!("{}: {total} impostors {counts:?}", row.name);
    assert!(
        failures.is_empty(),
        "{} impostor(s) accepted or refused wrongly:\n{}",
        failures.len(),
        failures.join("\n")
    );
}

#[test]
fn impostors_create_bounty_sol() {
    run_row(0);
}

#[test]
fn impostors_create_bounty_token() {
    run_row(1);
}

#[test]
fn impostors_commit() {
    run_row(2);
}

#[test]
fn impostors_reveal() {
    run_row(3);
}

#[test]
fn impostors_claim_sol() {
    run_row(4);
}

#[test]
fn impostors_claim_token() {
    run_row(5);
}

#[test]
fn impostors_close_bounty_sol() {
    run_row(6);
}

#[test]
fn impostors_close_bounty_token() {
    run_row(7);
}

#[test]
fn impostors_close_submission() {
    run_row(8);
}

#[test]
fn impostors_submit_proof_sol() {
    run_row(9);
}

#[test]
fn impostors_submit_proof_token() {
    run_row(10);
}

#[test]
fn impostors_close_winner_record() {
    run_row(11);
}

#[test]
fn impostors_resize_proof_upload() {
    run_row(12);
}

#[test]
fn impostors_write_proof_upload() {
    run_row(13);
}

#[test]
fn impostors_close_proof_upload() {
    run_row(14);
}

#[test]
fn impostors_submit_uploaded_proof_sol() {
    run_row(15);
}

#[test]
fn impostors_submit_uploaded_proof_token() {
    run_row(16);
}

// ---------------------------------------------------------------------------
// Guards: the table cannot fall behind the program or the spec
// ---------------------------------------------------------------------------

/// Every discriminator the program accepts has exactly one row, and every row
/// is for a discriminator the program accepts. A discriminator added without a
/// row fails here.
#[test]
fn every_instruction_has_exactly_one_row() {
    let table = rows();
    for byte in 0..=u8::MAX {
        let accepted = ProgramInstruction::try_from(byte).is_ok();
        let rows_for = table.iter().filter(|r| r.discriminator == byte).count();
        if accepted {
            assert_eq!(
                rows_for, 1,
                "discriminator {byte} is accepted by the program and needs exactly one row"
            );
        } else {
            assert_eq!(
                rows_for, 0,
                "discriminator {byte} has a row but the program does not accept it"
            );
        }
    }
}

/// Each row has as many slots as the spec's account list (5.3), the baseline
/// instruction passes that many accounts, carries the row's discriminator, and
/// its signer and writable flags are the spec's.
#[test]
fn every_row_matches_the_spec_account_list() {
    for row in rows() {
        let kinds: Vec<Option<MintKind>> = if is_token_row(row.discriminator) {
            KINDS.iter().map(|k| Some(*k)).collect()
        } else {
            vec![None]
        };
        for kind in kinds {
            let base = (row.build)(kind);
            let label = format!("{} {:?}", row.name, kind);
            assert_eq!(
                base.slots.len(),
                row.spec_accounts,
                "{label}: slots against the spec's account list"
            );
            assert_eq!(
                base.case.ix.accounts.len(),
                row.spec_accounts,
                "{label}: accounts of the baseline instruction"
            );
            assert_eq!(
                base.case.ix.data[0], row.discriminator,
                "{label}: discriminator of the baseline instruction"
            );
            for (i, slot) in base.slots.iter().enumerate() {
                let meta = &base.case.ix.accounts[i];
                assert_eq!(meta.is_signer, slot.signer, "{label}: slot {i} signer flag");
                assert_eq!(
                    meta.is_writable, slot.writable,
                    "{label}: slot {i} writable flag"
                );
            }
        }
    }
}

/// The spec's signer and writable flags (5.3), written out once more here so
/// that a change to a row's flags cannot pass unnoticed: (discriminator, flags
/// per account as "s", "w", "sw" or "").
#[test]
fn row_flags_are_the_specs() {
    let spec: [(u8, &[&str]); 17] = [
        (0, &["sw", "w", ""]),
        (1, &["sw", "w", "", "w", "w", "", "", ""]),
        (2, &["sw", "w", "w", ""]),
        (3, &["s", "w", "w"]),
        (4, &["w", "w", "w"]),
        (5, &["w", "w", "w", "", "w", "w", ""]),
        (6, &["sw", "w"]),
        (7, &["sw", "w", "", "w", "w", ""]),
        (8, &["sw", "w", ""]),
        (9, &["sw", "w", "w", ""]),
        (10, &["sw", "w", "w", "", "w", "w", "", ""]),
        (11, &["sw", "w", ""]),
        (12, &["sw", "", "w", ""]),
        (13, &["s", "w"]),
        (14, &["sw", "w"]),
        (15, &["sw", "w", "w", "", ""]),
        (16, &["sw", "w", "w", "", "", "w", "w", "", ""]),
    ];
    for (discriminator, flags) in spec {
        let row = rows()
            .into_iter()
            .find(|r| r.discriminator == discriminator)
            .unwrap();
        let kind = is_token_row(discriminator).then_some(MintKind::Spl);
        let base = (row.build)(kind);
        for (i, f) in flags.iter().enumerate() {
            assert_eq!(
                base.slots[i].signer,
                f.contains('s'),
                "{} slot {i} signer",
                row.name
            );
            assert_eq!(
                base.slots[i].writable,
                f.contains('w'),
                "{} slot {i} writable",
                row.name
            );
        }
    }
}
