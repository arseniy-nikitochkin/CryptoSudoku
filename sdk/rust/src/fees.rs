//! Compute limit and priority fee (spec 7.2 "Compute limit", "Priority fee").
//!
//! The bases are the worst rows of `docs/compute.md` (Mollusk with the real token programs,
//! `program/benches/compute.rs`), at address-search bump 255 and without the compute budget
//! instructions. `compute_unit_limit` adds `255 - bump` candidates for each searched address at the
//! price of that search, the creation of token accounts, 300 units for the compute budget pair and
//! then 10%.
//!
//! What the tables of that file leave to the caller:
//!
//! - A create costs 130 units per given cell, and the rows are measured on a board whose every
//!   third cell is empty (10, 54 and 170 givens). The tables here hold the cost with no given cell,
//!   and the limit adds [`GIVEN_CELL_UNITS`] for each given cell of the board.
//! - Lamports sent to the Bounty's address below the rent add 2,277 units to a create, and to the
//!   vault's address 1,335, so the limit always adds both.
//! - `reveal` varies by about half a unit per cell with the givens, so half a unit per cell is
//!   added. Every list is sized as a full list of 32.
//! - `claim_*` is the last of 32 sent by someone else, `commit` is the first with lamports below
//!   the rent at the Submission's address, and `close_bounty_token` is always the refund, sweep
//!   and close row, because anyone can put tokens into the vault after the read.
//! - `submit_proof_*` is the proof-mode table, a new winner record at bump 255. Lamports sent to
//!   the record's address below the rent add 2,275 units, so the limit always adds
//!   [`PREFUNDED_RECORD_UNITS`]. The rows are those of the Groth16 schemes (1, 2 and 3), which
//!   differ by at most 3 units; scheme 4 (PLONK) adds [`PLONK_EXTRA`]. `close_winner_record` is the dearer of its two rows, a Bounty of
//!   another instance at the address. A proof-mode create costs a unit less than a commit-reveal
//!   one, and a proof-mode close what a commit-reveal close does (684 for SOL, one above the row
//!   used here), so both use the commit-reveal rows.
//!
//! - Scheme 5 (STARK) costs what its proof makes it: the rows gave 508,802 to 520,183 units for SOL
//!   over four proofs, and the verifier alone varied by 27,448 over 20. [`STARK_EXTRA`] puts the
//!   SOL row at 530,000. The cost of a write, a close and a cut of a proof upload does not depend
//!   on its length.
//!
//! Not measured: a mint whose extension data is large, and account extensions beyond
//! `ImmutableOwner`. A transaction that runs out of compute is signed again once with twice the
//! limit (spec 7.2), which covers them.

use crate::provers::STARK_SCHEME;

/// The cheapest compute unit price, in micro-lamports (spec 7.2).
const MIN_PRICE: u64 = 1_000;
/// Base fee per signature, in lamports.
const LAMPORTS_PER_SIGNATURE: u64 = 5_000;
/// Floor of the default cap on a SOL bounty, in lamports.
const MIN_CAP_SOL: u64 = 5_000;
/// Ceiling of the default cap, in lamports.
pub(crate) const MAX_CAP: u64 = 10_000_000;
/// The protocol's ceiling on a transaction's compute units.
pub(crate) const MAX_COMPUTE_UNIT_LIMIT: u32 = 1_400_000;

/// Units of the two compute budget instructions.
const COMPUTE_BUDGET_UNITS: u64 = 300;
/// Units a create costs for each given cell (measured 130).
const GIVEN_CELL_UNITS: u64 = 131;
/// Units a create adds when lamports sit at the Bounty's address below the rent.
const PREFUNDED_BOUNTY_UNITS: u64 = 2_300;
/// Units a proof adds when lamports sit at the winner record's address below the rent (measured
/// 2,275).
const PREFUNDED_RECORD_UNITS: u64 = 2_300;
/// Units that creating a token account adds when lamports sit at its address below the rent: the
/// vault of a token create, and each associated token account a claim or a close creates.
const PREFUNDED_TOKEN_ACCOUNT_UNITS: u64 = 1_340;
/// Units one candidate bump costs in the program's own address search (351, 356 or 362).
const PROGRAM_SEARCH_UNITS: u64 = 365;
/// Units one candidate bump costs in the Associated Token Account program's search.
const ASSOCIATED_SEARCH_UNITS: u64 = 1_500;
/// The first candidate bump: the bases are at this bump.
const FIRST_BUMP: u8 = 255;
/// The givens of the benchmark's boards, by box side 2, 3, 4.
const FIXTURE_GIVENS: [u64; 3] = [10, 54, 170];
/// Units per given cell inside the rows of the benchmark.
const MEASURED_CELL_UNITS: u64 = 130;

/// The token program and mint a token instruction runs against.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum TokenVariant {
    /// SPL Token.
    Spl,
    /// Token-2022 with a mint that has no extension.
    Token2022,
    /// Token-2022 with a mint that has extensions, or one that was not read: the dearest case.
    Token2022Extensions,
}

impl TokenVariant {
    fn index(self) -> usize {
        match self {
            Self::Spl => 0,
            Self::Token2022 => 1,
            Self::Token2022Extensions => 2,
        }
    }
}

/// One instruction of the program, with what its cost depends on.
#[derive(Debug, Clone, Copy)]
pub(crate) enum Part {
    CreateSol {
        box_side: u8,
        scheme: Option<u16>,
        givens: usize,
    },
    CreateToken {
        box_side: u8,
        scheme: Option<u16>,
        givens: usize,
        token: TokenVariant,
    },
    Commit,
    Reveal {
        box_side: u8,
    },
    ClaimSol,
    ClaimToken(TokenVariant),
    CloseSol,
    CloseToken(TokenVariant),
    CloseSubmission,
    SubmitProofSol {
        box_side: u8,
        scheme: Option<u16>,
    },
    SubmitProofToken {
        box_side: u8,
        scheme: Option<u16>,
        token: TokenVariant,
    },
    CloseWinnerRecord,
    /// What `submit_uploaded_proof_*` costs above `submit_proof_*`.
    ReadUpload,
    ResizeUpload,
    WriteUpload,
    CloseUpload,
}

/// What a transaction does, for sizing its compute limit.
#[derive(Debug, Clone, Default)]
pub(crate) struct Work {
    pub parts: Vec<Part>,
    /// The bump of each address the program itself searches in these instructions.
    pub search_bumps: Vec<u8>,
    /// The bump of each address the Associated Token Account program searches.
    pub associated_bumps: Vec<u8>,
    /// The associated token accounts the transaction creates.
    pub created: Vec<TokenVariant>,
}

/// Index of a box side into the tables by board size.
fn size(box_side: u8) -> usize {
    usize::from(box_side.clamp(2, 4) - 2)
}

/// A create row of `docs/compute.md` less the given cells it was measured with.
const fn create_row(row: [u64; 3]) -> [u64; 3] {
    [
        row[0] - MEASURED_CELL_UNITS * FIXTURE_GIVENS[0],
        row[1] - MEASURED_CELL_UNITS * FIXTURE_GIVENS[1],
        row[2] - MEASURED_CELL_UNITS * FIXTURE_GIVENS[2],
    ]
}

// Board sizes 4x4, 9x9, 16x16.
const CREATE_SOL: [u64; 3] = create_row([5_000, 11_175, 27_480]);
const CREATE_TOKEN: [[u64; 3]; 3] = [
    create_row([20_481, 26_656, 42_961]),
    create_row([25_280, 31_455, 47_760]),
    create_row([31_061, 37_236, 53_541]),
];
const REVEAL: [u64; 3] = [4_825, 15_169, 43_023];
const COMMIT: u64 = 4_623;
const CLAIM_SOL: u64 = 1_183;
const CLAIM_TOKEN: [u64; 3] = [3_183, 5_120, 7_661];
const CLOSE_SOL: u64 = 683;
const CLOSE_TOKEN: [u64; 3] = [5_019, 10_362, 15_444];
const CLOSE_SUBMISSION: u64 = 1_027;
const SUBMIT_PROOF_SOL: [u64; 3] = [90_191, 100_437, 131_050];
const SUBMIT_PROOF_TOKEN: [[u64; 3]; 3] = [
    [91_766, 102_012, 132_625],
    [93_700, 103_946, 134_559],
    [96_241, 106_487, 137_100],
];
/// The scheme id of PLONK (spec 15.2).
const PLONK_SCHEME: u16 = 4;
/// Units a create with scheme 4 costs above one with another scheme (measured 4,576): the program
/// reads the scheme's key, whose numbers it converts.
const PLONK_CREATE_EXTRA: u64 = 4_700;
/// Units the verifier of scheme 4 costs above that of the Groth16 schemes. It varies with the
/// proof: the table's difference, plus the 2,300 (4x4) and 1,900 (9x9) that the dearest proof
/// measured is above it, rounded up. The scheme has no key for 16x16.
const PLONK_EXTRA: [u64; 3] = [295_000, 311_000, 0];
/// Units the verifier of scheme 5 costs above that of the Groth16 schemes, for its dearest proofs.
/// The scheme is for 4x4 boards only.
const STARK_EXTRA: u64 = 440_000;
const CLOSE_WINNER_RECORD: u64 = 699;
/// A submit that reads its proof from an upload (measured 276 to 277 more).
const READ_UPLOAD: u64 = 300;
/// The dearest growth (2,138), or a creation with lamports below the rent at the address, which
/// costs 2,277 more than one without (1,911) for the program's other accounts.
const RESIZE_UPLOAD: u64 = 4_200;
const WRITE_UPLOAD: u64 = 373;
const CLOSE_UPLOAD: u64 = 374;
/// One idempotent creation of an associated token account, new, at bump 255.
const TOKEN_ACCOUNT_CREATE: [u64; 3] = [13_525, 16_353, 19_436];

impl Part {
    fn units(self) -> u64 {
        match self {
            Self::CreateSol {
                box_side,
                scheme,
                givens,
            } => CREATE_SOL[size(box_side)] + create_extra(givens, scheme) + PREFUNDED_BOUNTY_UNITS,
            Self::CreateToken {
                box_side,
                scheme,
                givens,
                token,
            } => {
                CREATE_TOKEN[token.index()][size(box_side)]
                    + create_extra(givens, scheme)
                    + PREFUNDED_BOUNTY_UNITS
                    + PREFUNDED_TOKEN_ACCOUNT_UNITS
            }
            Self::Commit => COMMIT,
            Self::Reveal { box_side } => {
                let cells = u64::from(box_side).pow(4);
                REVEAL[size(box_side)] + cells / 2
            }
            Self::ClaimSol => CLAIM_SOL,
            Self::ClaimToken(token) => CLAIM_TOKEN[token.index()],
            Self::CloseSol => CLOSE_SOL,
            Self::CloseToken(token) => CLOSE_TOKEN[token.index()],
            Self::CloseSubmission => CLOSE_SUBMISSION,
            Self::SubmitProofSol { box_side, scheme } => {
                SUBMIT_PROOF_SOL[size(box_side)]
                    + scheme_extra(scheme, box_side)
                    + PREFUNDED_RECORD_UNITS
            }
            Self::SubmitProofToken {
                box_side,
                scheme,
                token,
            } => {
                SUBMIT_PROOF_TOKEN[token.index()][size(box_side)]
                    + scheme_extra(scheme, box_side)
                    + PREFUNDED_RECORD_UNITS
            }
            Self::CloseWinnerRecord => CLOSE_WINNER_RECORD,
            Self::ReadUpload => READ_UPLOAD,
            Self::ResizeUpload => RESIZE_UPLOAD,
            Self::WriteUpload => WRITE_UPLOAD,
            Self::CloseUpload => CLOSE_UPLOAD,
        }
    }
}

/// What the bounty's scheme adds to the Groth16 rows.
fn scheme_extra(scheme: Option<u16>, box_side: u8) -> u64 {
    match scheme {
        Some(PLONK_SCHEME) => PLONK_EXTRA[size(box_side)],
        Some(STARK_SCHEME) => STARK_EXTRA,
        _ => 0,
    }
}

/// What a create costs for its given cells and its scheme.
fn create_extra(givens: usize, scheme: Option<u16>) -> u64 {
    let cells = GIVEN_CELL_UNITS.saturating_mul(u64::try_from(givens).unwrap_or(0));
    if scheme == Some(PLONK_SCHEME) {
        cells + PLONK_CREATE_EXTRA
    } else {
        cells
    }
}

/// The compute limit of a transaction: the measured cost of its instructions, the candidates of
/// each searched address beyond the first, the token account creations and the compute budget
/// instructions, plus 10%, rounded up (spec 7.2).
pub(crate) fn compute_unit_limit(work: &Work) -> u32 {
    let mut units = COMPUTE_BUDGET_UNITS;
    units += work.parts.iter().map(|part| part.units()).sum::<u64>();
    let beyond = |bump: &u8| u64::from(FIRST_BUMP.saturating_sub(*bump));
    units += work.search_bumps.iter().map(beyond).sum::<u64>() * PROGRAM_SEARCH_UNITS;
    units += work.associated_bumps.iter().map(beyond).sum::<u64>() * ASSOCIATED_SEARCH_UNITS;
    units += work
        .created
        .iter()
        .map(|variant| TOKEN_ACCOUNT_CREATE[variant.index()] + PREFUNDED_TOKEN_ACCOUNT_UNITS)
        .sum::<u64>();
    let limit = (units * 11).div_ceil(10);
    u32::try_from(limit).map_or(MAX_COMPUTE_UNIT_LIMIT, |l| l.min(MAX_COMPUTE_UNIT_LIMIT))
}

/// The 75th percentile of recent fees, rounded up; zero when there are none.
pub(crate) fn percentile_75(fees: &[u64]) -> u64 {
    let mut sorted = fees.to_vec();
    sorted.sort_unstable();
    let rank = (sorted.len() * 3).div_ceil(4);
    rank.checked_sub(1)
        .and_then(|i| sorted.get(i))
        .copied()
        .unwrap_or(0)
}

/// The first price of an action, in micro-lamports per compute unit: 10% above the 75th
/// percentile of recent fees, at least 1,000 (spec 7.2).
pub(crate) fn starting_price(percentile: u64) -> u64 {
    let raised = (u128::from(percentile) * 11).div_ceil(10);
    u64::try_from(raised).unwrap_or(u64::MAX).max(MIN_PRICE)
}

/// The price of a signature after `expiries` versions that expired: the start doubled once for
/// each, then cut so that the priority fee in lamports stays within `cap`.
pub(crate) fn price_for_signing(start: u64, expiries: u32, units: u32, cap: u64) -> u64 {
    let wanted = u128::from(start) << expiries.min(64);
    let ceiling = u128::from(cap) * 1_000_000 / u128::from(units.max(1));
    u64::try_from(wanted.min(ceiling)).unwrap_or(u64::MAX)
}

/// The priority fee in lamports: `ceil(price * units / 1,000,000)`.
pub(crate) fn priority_fee(price: u64, units: u32) -> u64 {
    let fee = (u128::from(price) * u128::from(units)).div_ceil(1_000_000);
    u64::try_from(fee).unwrap_or(u64::MAX)
}

/// The fee a transaction pays: the base fee of its signatures plus the priority fee.
pub(crate) fn total_fee(signatures: usize, price: u64, units: u32) -> u64 {
    (signatures as u64)
        .saturating_mul(LAMPORTS_PER_SIGNATURE)
        .saturating_add(priority_fee(price, units))
}

/// The default cap on the priority fee in lamports (spec 7.2): `min(max(prize / 100, 5,000),
/// 10,000,000)` on a SOL bounty and 10,000,000 on a token bounty, since the SDK knows no price.
pub(crate) fn default_fee_cap(sol: bool, prize_per_winner: u64) -> u64 {
    if sol {
        (prize_per_winner / 100).clamp(MIN_CAP_SOL, MAX_CAP)
    } else {
        MAX_CAP
    }
}

/// The cap for `recover_rent`: a tenth of the rent the call returns.
pub(crate) fn recover_rent_fee_cap(returned_rent: u64) -> u64 {
    returned_rent / 10
}
